// Trae CN provider for the bridge.
//
// Two ways an account enters cn.json:
//   - Bridge browser OAuth (trae-oauth.mjs): each account signs in through
//     Trae's native browser authorization flow with its own synthetic device
//     identity. These sessions are independent of the Trae IDE login slot, so
//     several of them can stay valid at the same time.
//   - Trae IDE mirror: the connector's credential store is pinned to the
//     bridge's own copy path and re-reads the IDE storage on every scan.
//
// Trae keeps one active login per account: signing the same account in
// elsewhere revokes the previous tokens, and switching the IDE account
// revokes the account the IDE just left. IDE-derived accounts therefore only
// stay valid while they are the IDE's current login; earlier ones are kept as
// copies, reported as 登录失效, and show their last successful credits.
// Refresh policy for IDE-derived accounts:
//   - Trae IDE running  -> never exchange a real-device refresh token; read
//     the IDE's freshest token and, if already expired, ask the user to let
//     the IDE refresh it (or close the IDE).
//   - Trae IDE closed   -> refresh here and write the new token back into the
//     IDE's storage.json (same encryption the IDE uses), so the next IDE start
//     still sees a valid login.
// OAuth accounts refresh with their own synthetic device instead.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadConnector } from './connectors.mjs';
import { backupFile, atomicWriteFile } from './config.mjs';
import { TRAE_AUTH_STORAGE_KEY, encryptTraeStorageValue, parseTraeAuthValue, traeStorageValueType } from './trae-crypto.mjs';
import { createTraeOAuthLogin, refreshOAuthCredential } from './trae-oauth.mjs';

const REGION = 'cn';

export async function createTraeProvider({ stateDir, log }) {
  const mod = await loadConnector('dsh-connect-trae');
  const {
    TraeCredentialStore,
    TraeCatalog,
    TraeSoloUpstreamClient,
    TraeSoloBridge,
    TraeDelegatingUpstreamClient,
    createTraeShim,
    TraeSoloRemoteCatalogClient,
    TraeOfficialRosterClient,
    resolveTraeIdentity,
    traeStorageCandidates,
    refreshTraeCredential,
    mergeTraeModelSources,
    withChatCallableFunctions,
    applyOfficialRoster,
    orderTraeModels,
    wireTargetsOf,
    TRAE_AGENT_V3_DIRECTORY_FUNCTIONS,
    normalizeTraeCredential,
    regionOfEdition,
    TraeUsageClient,
  } = mod;

  const base = path.join(stateDir, 'credentials', 'trae');
  const ownPath = path.join(base, 'cn.json');
  const legacyPath = path.join(base, 'legacy.json');

  function traeAccountId(credential) {
    const canonicalUserId = (credential.uidFusionInfo && (credential.uidFusionInfo.newUid || credential.uidFusionInfo.businessUid))
      || credential.userId || credential.accountName || 'unknown';
    const stable = `${credential.edition}\0${canonicalUserId}`;
    return crypto.createHash('sha256').update(stable).digest('hex').slice(0, 24);
  }

  let lastCatalogAt = 0;
  let catalogError = '';
  let wire = { byId: new Map(), byName: new Map() };
  const wireResolver = (displayId) => wire.byId.get(displayId) ?? wire.byName.get(String(displayId ?? '').trim().toLowerCase());

  // ----------------------------------------------------------------- identity
  const identity = async () => {
    let preferred;
    try { preferred = (await store.current())?.edition; } catch {}
    const hint = preferred;
    const candidates = traeStorageCandidates().filter(
      (item) => item.source === 'desktop' && (hint !== undefined ? item.edition === hint : regionOfEdition(item.edition) === REGION),
    );
    return resolveTraeIdentity(candidates, hint ?? 'cn');
  };

  const refreshDeviceSafe = async () => {
    try {
      const value = await identity();
      return {
        deviceId: value.deviceId,
        machineId: value.machineId,
        ...(value.deviceName === undefined ? {} : { deviceName: value.deviceName }),
        ...(value.deviceModel === undefined ? {} : { deviceModel: value.deviceModel }),
        ...(value.deviceBrand === undefined ? {} : { deviceBrand: value.deviceBrand }),
        ...(value.deviceCpu === undefined ? {} : { deviceCpu: value.deviceCpu }),
        ...(value.osVersion === undefined ? {} : { osVersion: value.osVersion }),
        ...(value.appVersion === undefined ? {} : { appVersion: value.appVersion }),
        ...(value.deviceKeyPair === undefined ? {} : { deviceKeyPair: value.deviceKeyPair }),
      };
    } catch { return undefined; }
  };

  // ------------------------------------------------- virtual device sessions
  // 为每个 Trae 账号生成一份虚拟设备身份（devices.json），用账号的 refresh token
  // 换取一套桥自己的令牌，之后桥的续期不再复用 IDE 的设备身份，也不回写 IDE 的
  // storage.json。实测在 Trae IDE 切到另一个账号时，上游仍会吊销旧账号的
  // access/refresh token，所以同一时刻只有 IDE 当前登录的账号有效；旧账号副本
  // 保留在 cn.json 中并标为登录失效，直到重新登录。积分接口返回 401 时保留
  // 最后一次成功读数（last-credits.json），供面板显示「上次读数」。
  const devicesPath = path.join(base, 'devices.json');

  function loadDevices() {
    try {
      const doc = JSON.parse(fs.readFileSync(devicesPath, 'utf8'));
      if (doc && typeof doc === 'object' && doc.devices && typeof doc.devices === 'object') return doc;
    } catch { /* first run */ }
    return { version: 1, devices: {} };
  }

  const devicesDoc = loadDevices();

  function saveDevices() {
    try {
      atomicWriteFile(devicesPath, `${JSON.stringify(devicesDoc, null, 2)}\n`, { mode: 0o600 });
    } catch (error) {
      log(`trae: devices.json save failed: ${error?.message ?? error}`);
    }
  }

  function tokenFingerprint(token) {
    return crypto.createHash('sha256').update(String(token || '')).digest('hex').slice(0, 32);
  }

  function toVirtualDevice(entry) {
    return {
      deviceId: entry.deviceId,
      machineId: entry.machineId,
      ...(entry.deviceName === undefined ? {} : { deviceName: entry.deviceName }),
      ...(entry.deviceModel === undefined ? {} : { deviceModel: entry.deviceModel }),
      ...(entry.deviceBrand === undefined ? {} : { deviceBrand: entry.deviceBrand }),
      ...(entry.deviceCpu === undefined ? {} : { deviceCpu: entry.deviceCpu }),
      ...(entry.osVersion === undefined ? {} : { osVersion: entry.osVersion }),
      ...(entry.appVersion === undefined ? {} : { appVersion: entry.appVersion }),
      deviceKeyPair: entry.deviceKeyPair,
    };
  }

  async function getOrCreateVirtualDevice(accountId) {
    if (devicesDoc.devices[accountId]) return devicesDoc.devices[accountId];
    const real = (await refreshDeviceSafe().catch(() => undefined)) || {};
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const seed = crypto.randomBytes(32);
    const num = BigInt(`0x${seed.subarray(0, 8).toString('hex')}`);
    const deviceId = String(1000000000000000n + (num % 9000000000000000n));
    const machineId = crypto.createHash('sha256').update(`trae-bridge-machine\0${accountId}\0${seed.toString('hex')}`).digest('hex');
    const entry = {
      deviceId,
      machineId,
      deviceKeyPair: { privateKeyPEM: privateKey, publicKeyPEM: publicKey },
      ...(real.deviceName === undefined ? {} : { deviceName: real.deviceName }),
      ...(real.deviceModel === undefined ? {} : { deviceModel: real.deviceModel }),
      ...(real.deviceBrand === undefined ? {} : { deviceBrand: real.deviceBrand }),
      ...(real.deviceCpu === undefined ? {} : { deviceCpu: real.deviceCpu }),
      ...(real.osVersion === undefined ? {} : { osVersion: real.osVersion }),
      ...(real.appVersion === undefined ? {} : { appVersion: real.appVersion }),
      createdAt: Date.now(),
    };
    devicesDoc.devices[accountId] = entry;
    saveDevices();
    log(`trae: 为账号 ${accountId.slice(0, 8)} 创建独立虚拟设备 ${deviceId}`);
    return entry;
  }

  function loadOwnCredentials() {
    try {
      const doc = JSON.parse(fs.readFileSync(ownPath, 'utf8'));
      if (Array.isArray(doc && doc.credentials)) return doc.credentials;
    } catch { /* unreadable */ }
    return [];
  }

  function writeOwnCredentials(credentials) {
    atomicWriteFile(ownPath, `${JSON.stringify({ version: 2, credentials }, null, 2)}\n`, { mode: 0o600 });
  }

  const oauthLogin = createTraeOAuthLogin({
    stateDir,
    log,
    traeAccountId,
    devicesDoc,
    saveDevices,
    loadOwnCredentials,
    writeOwnCredentials,
    onAccountSaved: () => { creditsCache = { at: 0, accounts: null }; },
  });

  async function applyRefreshedCredential(accountId, cred, device, outcome, label) {
    const refreshed = {
      ...cred,
      accessToken: outcome.accessToken,
      ...(outcome.refreshToken === undefined ? {} : { refreshToken: outcome.refreshToken }),
      expiresAtMs: outcome.expiresAtMs,
      ...(outcome.refreshExpiresAtMs === undefined ? {} : { refreshExpiresAtMs: outcome.refreshExpiresAtMs }),
      source: 'dsh',
    };
    const own = loadOwnCredentials();
    const idx = own.findIndex((c) => traeAccountId(c) === accountId);
    if (idx >= 0) own[idx] = refreshed; else own.push(refreshed);
    writeOwnCredentials(own);
    delete device.failedFingerprint;
    delete device.failedError;
    device.bridgedFingerprint = tokenFingerprint(refreshed.refreshToken || cred.refreshToken || '');
    device.bridgedAt = Date.now();
    saveDevices();
    creditsCache = { at: 0, accounts: null };
    log(`trae: ${label} 已续期令牌（${device.deviceId}）`);
    return refreshed;
  }

  const securing = new Map();

  async function ensureBridgeSession(accountId) {
    if (!accountId) return { ok: false, error: '缺少账号 id' };
    if (securing.has(accountId)) return securing.get(accountId);
    const job = (async () => {
      try {
        const all = await store.readAll().catch(() => []);
        const cred = all.find((c) => traeAccountId(c) === accountId);
        if (!cred || !cred.refreshToken) return { ok: false, error: '没有可用的 refresh token' };
        const fp = tokenFingerprint(cred.refreshToken);
        const device = await getOrCreateVirtualDevice(accountId);
        if (device.bridgedFingerprint === fp) return { ok: true, already: true };
        if (device.failedFingerprint === fp) return { ok: false, error: device.failedError || '上次交换失败', cached: true };
        try {
          const label = cred.accountName || accountId.slice(0, 8);
          const outcome = await refreshTraeCredential(cred, undefined, toVirtualDevice(device));
          await applyRefreshedCredential(accountId, cred, device, outcome, label);
          log(`trae: ${label} 已启用桥独立设备会话（${device.deviceId}）`);
          return { ok: true };
        } catch (error) {
          const msg = String(error?.message ?? error);
          device.failedFingerprint = fp;
          device.failedError = msg;
          saveDevices();
          log(`trae: ${cred.accountName || accountId.slice(0, 8)} 独立设备会话建立失败：${msg}`);
          return { ok: false, error: msg };
        }
      } finally {
        securing.delete(accountId);
      }
    })();
    securing.set(accountId, job);
    return job;
  }

  // ------------------------------------------------------------------ store
  const store = new TraeCredentialStore({
    region: REGION,
    edition: 'auto',
    ownPath,
    legacyOwnPath: legacyPath,
    refreshMarginMs: 5 * 60 * 1000,
    refresh: async (credential) => {
      const virtual = devicesDoc.devices[traeAccountId(credential)];
      if (virtual) {
        let outcome;
        if (virtual.identitySource === 'oauth') {
          try {
            outcome = await refreshTraeCredential(credential, undefined, toVirtualDevice(virtual));
          } catch (error) {
            log(`trae: ${credential.accountName || 'OAuth 账号'} 连接器续期失败，尝试 OAuth 设备续期：${error?.message ?? error}`);
            outcome = await refreshOAuthCredential(credential, virtual, { log, stateDir });
          }
        } else {
          outcome = await refreshTraeCredential(credential, undefined, toVirtualDevice(virtual));
        }
        virtual.bridgedFingerprint = tokenFingerprint(outcome.refreshToken || credential.refreshToken || '');
        virtual.bridgedAt = Date.now();
        delete virtual.failedFingerprint;
        delete virtual.failedError;
        saveDevices();
        return outcome;
      }
      const running = await isAppRunning();
      if (running) {
        if (credential.expiresAtMs > Date.now() + 30_000) {
          return {
            accessToken: credential.accessToken,
            expiresAtMs: credential.expiresAtMs,
            ...(credential.refreshToken === undefined ? {} : { refreshToken: credential.refreshToken }),
            ...(credential.refreshExpiresAtMs === undefined ? {} : { refreshExpiresAtMs: credential.refreshExpiresAtMs }),
            ...(credential.host === undefined ? {} : { host: credential.host }),
          };
        }
        throw new Error('Trae IDE 正在运行且令牌已过期；请回到 Trae 让它自动续期，或关闭 Trae 后由桥续期。');
      }
      const outcome = await refreshTraeCredential(credential, undefined, await refreshDeviceSafe());
      const merged = {
        ...credential,
        accessToken: outcome.accessToken,
        ...(outcome.refreshToken === undefined ? {} : { refreshToken: outcome.refreshToken }),
        expiresAtMs: outcome.expiresAtMs,
        ...(outcome.refreshExpiresAtMs === undefined ? {} : { refreshExpiresAtMs: outcome.refreshExpiresAtMs }),
        ...(outcome.host === undefined ? {} : { host: outcome.host }),
        source: 'bridge',
      };
      writeBackToIde(merged).catch((error) => log(`trae: write-back failed: ${error?.message ?? error}`));
      return outcome;
    },
  });

  async function isAppRunning() {
    try {
      const set = await store.runningApps();
      return set instanceof Set && set.size > 0;
    } catch { return false; }
  }

  // --------------------------------------------------------------- write-back
  async function writeBackToIde(credential) {
    if (await isAppRunning()) return; // the IDE would flush its memory state over the edit
    const candidates = traeStorageCandidates().filter(
      (candidate) => candidate.source === 'desktop' && candidate.edition === credential.edition,
    );
    for (const candidate of candidates) {
      let doc;
      try { doc = JSON.parse(await fs.promises.readFile(candidate.path, 'utf8')); } catch { continue; }
      const encoded = doc?.[TRAE_AUTH_STORAGE_KEY];
      if (typeof encoded !== 'string') continue;
      let claims;
      try { claims = parseTraeAuthValue(encoded); } catch { continue; }
      const normalized = normalizeTraeCredential(claims, candidate.edition, 'desktop');
      if (normalized === undefined || traeAccountId(normalized) !== traeAccountId(credential)) continue;
      backupFile(candidate.path, 'trae-storage');
      const next = { ...claims };
      if ('token' in claims) next.token = credential.accessToken; else next.accessToken = credential.accessToken;
      if (credential.refreshToken !== undefined) next.refreshToken = credential.refreshToken;
      const existingExp = claims.expiredAt ?? claims.expiresAt;
      const useSeconds = typeof existingExp === 'number' ? existingExp <= 0xe8d4a51000 : true;
      const expMs = credential.expiresAtMs;
      if ('expiredAt' in claims) next.expiredAt = useSeconds ? Math.floor(expMs / 1000) : expMs;
      else if ('expiresAt' in claims) next.expiresAt = useSeconds ? Math.floor(expMs / 1000) : expMs;
      if (credential.refreshExpiresAtMs !== undefined) {
        const rExp = credential.refreshExpiresAtMs;
        if ('refreshExpiredAt' in claims) next.refreshExpiredAt = useSeconds ? Math.floor(rExp / 1000) : rExp;
        else if ('refreshExpiresAt' in claims) next.refreshExpiresAt = useSeconds ? Math.floor(rExp / 1000) : rExp;
      }
      try {
        const sealed = encryptTraeStorageValue(JSON.stringify(next), traeStorageValueType(encoded));
        atomicWriteFile(candidate.path, `${JSON.stringify({ ...doc, [TRAE_AUTH_STORAGE_KEY]: sealed }, null, 2)}\n`, { mode: 0o600 });
        log(`trae: wrote refreshed credential back to ${candidate.path}`);
      } catch (error) {
        log(`trae: storage rewrite failed for ${candidate.path}: ${error?.message ?? error}`);
      }
    }
  }

  // ---------------------------------------------------------------- discovery
  const remoteCatalog = new TraeSoloRemoteCatalogClient({ credential: () => resolveCredential(), log });
  const officialRoster = new TraeOfficialRosterClient({ credential: () => resolveCredential(), identity, log });
  const solo = new TraeSoloUpstreamClient({ credential: () => resolveCredential(), identity, route: 'solo', agentV3: true, log });
  const chatFunctions = TRAE_AGENT_V3_DIRECTORY_FUNCTIONS;

  async function discoverModels() {
    try {
      const remote = await remoteCatalog.fetchModels();
      const [wireModels, roster] = await Promise.all([solo.fetchModels(), officialRoster.fetch()]);
      const merged = mergeTraeModelSources(remote, wireModels, { allowTenantConfigured: false });
      const transportRows = wireModels.length > 0
        ? merged.filter((model) => model.wireFunction === undefined || model.wireFunction === 'solo_agent')
        : merged;
      const callable = withChatCallableFunctions(transportRows, chatFunctions);
      const official = applyOfficialRoster(callable, roster, chatFunctions);
      const visible = orderTraeModels(official.rows, REGION);
      catalog.set(visible);
      wire = wireTargetsOf(visible);
      lastCatalogAt = Date.now();
      catalogError = '';
      return visible;
    } catch (error) {
      catalogError = String(error?.message ?? error);
      throw error;
    }
  }

  // ---------------------------------------------------------------- catalog
  const catalog = new TraeCatalog(REGION);
  const soloBridge = new TraeSoloBridge(solo, catalog, wireResolver, log);
  const delegating = new TraeDelegatingUpstreamClient(soloBridge);
  const shim = createTraeShim({ catalog, routes: [{ label: 'solo', client: delegating }], logger: undefined });
  const accountShims = new Map();

  async function credentialForAccount(accountId) {
    const credential = await store.resolveCredentialOf(accountId);
    if (credential === undefined) throw new Error('trae: 该账号凭据不可用，请在输入框旁的账号选择中改选其它账号或重新登录。');
    return credential;
  }

  // One shim per account, lazily, for conversations pinned to a specific account.
  async function shimFor(accountId) {
    if (!accountId) return { baseUrl: shim.baseUrl(), token: shim.tokenOf('solo') };
    let entry = accountShims.get(accountId);
    if (entry === undefined) {
      const client = new TraeSoloUpstreamClient({
        credential: () => credentialForAccount(accountId),
        identity,
        route: 'solo',
        agentV3: true,
        log,
      });
      const bridge = new TraeSoloBridge(client, catalog, wireResolver, log);
      const delegate = new TraeDelegatingUpstreamClient(bridge);
      entry = { shim: createTraeShim({ catalog, routes: [{ label: 'solo', client: delegate }], logger: undefined }) };
      accountShims.set(accountId, entry);
      log(`trae: 为账号 ${String(accountId).slice(0, 8)} 创建独立转发通道`);
    }
    await entry.shim.ready;
    return { baseUrl: entry.shim.baseUrl(), token: entry.shim.tokenOf('solo') };
  }

  // --------------------------------------------------------------- resolve
  async function resolveCredential() {
    const credential = await store.current();
    if (credential === undefined) {
      throw new Error('trae: 尚未登录 Trae。请先在 Trae IDE 中登录，然后回到本页点击「重新检测」。');
    }
    if (credential.expiresAtMs > Date.now() + 60_000) return credential;
    if (await isAppRunning()) {
      const fresh = await store.current(); // rescan: the IDE may have refreshed in the meantime
      if (fresh !== undefined && fresh.expiresAtMs > Date.now() + 60_000) return fresh;
      throw new Error('trae: Trae IDE 正在运行且令牌已过期；请回到 Trae 让它自动续期，或关闭 Trae 后由桥续期。');
    }
    return store.resolve();
  }

  // ---------------------------------------------------------------- public
  async function accounts() {
    const rows = await store.accounts();
    const all = await store.readAll().catch(() => []);
    const byId = new Map(all.map((credential) => [traeAccountId(credential), credential]));
    return rows.map((row) => {
      const credential = byId.get(row.id);
      const rawSource = credential?.source;
      return {
        id: row.id,
        name: row.accountName || row.id,
        edition: row.edition,
        enterprise: row.enterprise === true,
        region: row.region,
        selected: row.selected === true,
        expiresAtMs: row.tokenExpiresAtMs,
        refreshExpiresAtMs: row.refreshExpiresAtMs,
        source: rawSource === 'desktop' ? 'ide' : rawSource === 'cli' ? 'cli' : 'bridge',
        canRefresh: typeof credential?.refreshToken === 'string' && credential.refreshToken !== '',
      };
    });
  }

  async function select(accountId) {
    const id = accountId || undefined;
    store.selectAccount(id);
    if (!id) return '';
    const rows = await store.accounts().catch(() => []);
    const hit = rows.find((row) => row.id === id) || rows.find((row) => row.selected === true);
    return hit ? hit.id : id;
  }

  async function currentAccountId() {
    try {
      const credential = await store.current();
      return credential ? traeAccountId(credential) : '';
    } catch { return ''; }
  }

  function models() {
    return catalog.current().map((m) => ({
      id: m.id,
      name: m.name,
      contextWindow: m.contextWindow ?? m.maxContextWindow,
      maxTokens: m.maxTokens,
      supportsImages: m.multimodal === true || (Array.isArray(m.input) && m.input.includes('image')),
      reasoning: m.reasoning,
      reasoningSupported: m.reasoningSupported === true,
      creditMultiplier: typeof m.creditMultiplier === 'number' ? m.creditMultiplier : undefined,
      activityDiscount: m.activityDiscount,
    }));
  }

  async function refreshNow() {
    // Refresh the selected credential now, regardless of its margin.
    const credential = await store.current();
    if (credential === undefined) throw new Error('trae: 尚未登录 Trae。');
    const bridged = Boolean(devicesDoc.devices[traeAccountId(credential)]);
    if (!bridged && await isAppRunning()) throw new Error('Trae IDE 正在运行：为避免和 IDE 抢同一份 refresh token，桥不会在 IDE 运行时续期。');
    return store.refreshNow(credential);
  }

  async function rescan() {
    try { await store.mirrorLocalLogins(); } catch (error) { log(`trae: mirror failed: ${error?.message ?? error}`); }
    const before = await accounts();
    await Promise.all(before.map((a) => ensureBridgeSession(a.id).catch(() => undefined)));
    const rows = await accounts();
    return rows;
  }

  async function ensureSessions() {
    const rows = await accounts().catch(() => []);
    return Promise.all(rows.map(async (a) => {
      const result = await ensureBridgeSession(a.id).catch((error) => ({ ok: false, error: String(error?.message ?? error) }));
      return { id: a.id, name: a.name, ...result };
    }));
  }

  async function status() {
    const list = await accounts().catch(() => []);
    return {
      provider: 'trae-cn',
      region: REGION,
      accounts: list,
      ideRunning: await isAppRunning(),
      catalog: { models: models().length, updatedAtMs: lastCatalogAt, error: catalogError },
    };
  }

  const CREDITS_TTL_MS = 60 * 1000;
  let creditsCache = { at: 0, accounts: null };
  let creditsPromise = null;
  const lastCreditsPath = path.join(base, 'last-credits.json');
  function loadLastCredits() {
    try {
      const doc = JSON.parse(fs.readFileSync(lastCreditsPath, 'utf8'));
      if (doc && typeof doc.accounts === 'object' && doc.accounts !== null) return doc;
    } catch { /* first run */ }
    return { version: 1, accounts: {} };
  }
  const lastCreditsDoc = loadLastCredits();
  function saveLastCredits() {
    try {
      atomicWriteFile(lastCreditsPath, `${JSON.stringify(lastCreditsDoc, null, 2)}\n`, { mode: 0o600 });
    } catch (error) {
      log(`trae: last-credits.json save failed: ${error?.message ?? error}`);
    }
  }
  const isAuthError = (message) => /http 401|not able to authenticate|"code"\s*:\s*"?(1001|4014)|code\s*(1001|4014)/i.test(String(message || ''));

  async function credits(force) {
    if (!force && creditsCache.accounts && Date.now() - creditsCache.at < CREDITS_TTL_MS) {
      return creditsCache.accounts;
    }
    if (!creditsPromise) {
      creditsPromise = (async () => {
        try {
          const list = await accounts().catch(() => []);
          const rows = await Promise.all(list.map(async (a) => {
            const base = { id: a.id, name: a.name, selected: a.selected };
            const last = lastCreditsDoc.accounts[a.id];
            try {
              await ensureBridgeSession(a.id).catch(() => undefined);
              let credential = await store.resolveCredentialOf(a.id);
              if (!credential) return { ...base, error: '未找到可用凭据', authExpired: true, ...(last ? { last } : {}) };
              const snapshotFor = (cred) => new TraeUsageClient({ credential: async () => cred }).snapshot();
              let snap;
              try {
                snap = await snapshotFor(credential);
              } catch (error) {
                const firstMsg = String(error?.message ?? error);
                if (!isAuthError(firstMsg)) throw error;
                let renewed = null;
                try { renewed = await store.refreshNow(credential); } catch { renewed = null; }
                if (renewed && renewed.accessToken && renewed.accessToken !== credential.accessToken) {
                  credential = renewed;
                  snap = await snapshotFor(credential);
                } else {
                  return { ...base, error: firstMsg, authExpired: true, ...(last ? { last } : {}) };
                }
              }
              const summary = snap && snap.summary ? snap.summary : {};
              const packs = snap && Array.isArray(snap.packs) ? snap.packs : [];
              const remainOf = (pack) => Math.max(0, (Number(pack.creditsLimit) || 0) - (Number(pack.consumedCredits) || 0));
              const totalAmount = Number(summary.totalAmount) || 0;
              const consumedAmount = Number(summary.consumedAmount) || 0;
              const available = Math.max(0, totalAmount - consumedAmount);
              const workAvailable = packs.filter((p) => p.availableEndpoint === 1).reduce((sum, p) => sum + remainOf(p), 0);
              const generalAvailable = packs.filter((p) => p.availableEndpoint === 0).reduce((sum, p) => sum + remainOf(p), 0);
              const row = {
                ...base,
                total: available,
                available,
                limit: totalAmount,
                consumed: consumedAmount,
                generalAvailable,
                workAvailable,
              };
              lastCreditsDoc.accounts[a.id] = {
                total: available,
                available,
                limit: totalAmount,
                consumed: consumedAmount,
                generalAvailable,
                workAvailable,
                at: Date.now(),
              };
              saveLastCredits();
              return row;
            } catch (error) {
              const msg = String(error?.message ?? error);
              return { ...base, error: msg, ...(isAuthError(msg) ? { authExpired: true } : {}), ...(last ? { last } : {}) };
            }
          }));
          creditsCache = { at: Date.now(), accounts: rows };
          return rows;
        } finally {
          creditsPromise = null;
        }
      })();
    }
    return creditsPromise;
  }

  function checkinSafe(error) {
    return String((error && error.message) || error || '')
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]')
      .slice(0, 240);
  }

  async function checkinAccount(accountId) {
    const device = devicesDoc.devices[accountId];
    const deviceId = device && typeof device.deviceId === 'string' ? device.deviceId : '';
    let credential;
    try { credential = await store.resolveCredentialOf(accountId); }
    catch (error) { return { status: 'fail', message: `读取凭据失败：${checkinSafe(error)}` }; }
    if (!credential) return { status: 'fail', message: '未找到可用凭据' };
    const attempt = async (cred) => {
      const client = new TraeUsageClient({
        credential: async () => cred,
        deviceId: async () => deviceId,
      });
      const status = await client.checkinStatus();
      if (status.enabled === false) return { status: 'skip', message: '当前无签到活动' };
      if (status.checkedIn) return { status: 'already', message: '今日已签到', reward: null, streak: 0 };
      if (status.didCheckedIn) return { status: 'already', message: '本设备今日已签到', reward: null, streak: 0 };
      const claim = await client.claimCheckin();
      if (claim.claimed) {
        let reward = null;
        try {
          const after = await client.checkinStatus();
          const before = Number(status.credits) || 0;
          const now = Number(after && after.credits) || 0;
          if (now > before) reward = now - before;
        } catch { /* reward readback is optional */ }
        return { status: 'success', message: '签到成功', reward, streak: 0 };
      }
      const message = checkinSafe(claim.message || `code=${claim.code}`);
      if (claim.code === 9095 || /already|已签到|今日已经签到|设备已签到/i.test(message)) {
        return { status: 'already', message: '今日已签到', reward: null, streak: 0 };
      }
      if (claim.code === 9004) return { status: 'fail', message: '缺少设备标识（9004）' };
      return { status: 'fail', message };
    };
    try {
      return await attempt(credential);
    } catch (error) {
      const message = checkinSafe(error);
      if (isAuthError(message)) {
        try {
          const renewed = await store.refreshNow(credential);
          if (renewed && renewed.accessToken && renewed.accessToken !== credential.accessToken) {
            return await attempt(renewed);
          }
        } catch { /* refresh failed: report the original refusal */ }
      }
      return { status: 'fail', message };
    }
  }

  return {
    providerId: 'trae-cn',
    region: REGION,
    kind: 'trae',
    store,
    client: solo,
    catalog,
    shim,
    shimFor,
    shimToken: () => shim.tokenOf('solo'),
    accounts,
    select,
    currentAccountId,
    loginStart: (options) => oauthLogin.start(options || {}),
    loginPoll: (loginId) => oauthLogin.poll(loginId),
    loginCancel: (loginId) => oauthLogin.cancel(loginId),
    loginCallback: (loginId, callbackUrl) => oauthLogin.callback(loginId, callbackUrl),
    models,
    discoverModels,
    refreshNow,
    checkinAccount,
    rescan,
    ensureSessions,
    status,
    credits,
  };
}
