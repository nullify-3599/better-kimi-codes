// WorkBuddy (CN / Global) provider for the bridge.
//
// The provider reuses the connector's credential store, upstream client,
// catalog and OpenAI-compatible loopback shim. The store is pinned to the
// bridge's OWN credential directory: no desktop-app scan, so the bridge and
// the WorkBuddy desktop app never share a refresh token.
//
// Sign-in is the connector's own OAuth flow (auth/state + auth/token), driven
// from the management page. Each login becomes an independent credential in
// the bridge's vault, which is what keeps accounts alive across switches.
import path from 'node:path';
import crypto from 'node:crypto';
import { loadConnector } from './connectors.mjs';

const API_PREFIX = '/v2/plugin';
const BILLING_BASE = {
  cn: 'https://www.codebuddy.cn',
  global: 'https://www.workbuddy.ai',
};

export async function createWorkBuddyProvider({ region, stateDir, log }) {
  const mod = await loadConnector('dsh-connect-workbuddy');
  const {
    WorkBuddyCredentialStore,
    WorkBuddyUpstreamClient,
    WorkBuddyCatalog,
    createWorkBuddyShim,
    deriveCatalog,
    workbuddyAccountId,
  } = mod;

  const base = path.join(stateDir, 'credentials', 'workbuddy', region);
  const client = new WorkBuddyUpstreamClient(undefined, {}, {});
  const storeOptions = {
    region,
    vaultDir: base,
    authDirs: [],
    desktopPath: path.join(base, '.no-desktop.json'),
    ownPath: path.join(base, '.own.json'),
    legacyOwnPath: path.join(base, '.legacy.json'),
    refresh: (credential) => client.refreshToken(credential),
    earlyRefreshEnabled: () => true,
  };
  const store = new WorkBuddyCredentialStore({ ...storeOptions });
  const catalog = new WorkBuddyCatalog(region);
  const shim = createWorkBuddyShim({ store, client, catalog });
  const accountShims = new Map();

  // One shim per account, lazily, for conversations pinned to a specific account.
  async function shimFor(accountId) {
    if (!accountId) return { baseUrl: shim.baseUrl(), token: shim.token() };
    let entry = accountShims.get(accountId);
    if (entry === undefined) {
      const pinned = new WorkBuddyCredentialStore({ ...storeOptions });
      pinned.selectAccount(accountId);
      entry = { shim: createWorkBuddyShim({ store: pinned, client, catalog }) };
      accountShims.set(accountId, entry);
      log(`workbuddy-${region}: 为账号 ${String(accountId).slice(0, 8)} 创建独立转发通道`);
    }
    await entry.shim.ready;
    return { baseUrl: entry.shim.baseUrl(), token: entry.shim.token() };
  }

  const providerId = `workbuddy-${region}`;
  const sessions = new Map();
  let lastCatalogAt = 0;
  let catalogError = '';

  async function refreshCatalog() {
    try {
      const credential = await store.resolve();
      const read = await client.fetchModels(credential);
      const models = deriveCatalog(read.models ?? [], new Set(), {});
      if (models.length > 0) {
        catalog.set(models, 'upstream', read.degraded);
        lastCatalogAt = Date.now();
        catalogError = '';
      }
      return models;
    } catch (error) {
      catalogError = String(error?.message ?? error);
      throw error;
    }
  }

  async function accounts() {
    const rows = await store.accounts();
    return rows.map((row) => ({
      id: row.id,
      name: row.accountName || row.id,
      domain: row.domain,
      source: 'oauth',
      selected: row.selected === true,
      expiresAtMs: row.tokenExpiresAtMs,
      issuedAtMs: row.credentialIssuedAtMs,
      enterprise: row.enterprise === true,
    }));
  }

  async function select(accountId) {
    store.selectAccount(accountId || undefined);
    return store.selectedAccountId();
  }

  async function currentAccountId() {
    try {
      const credential = await store.current();
      return credential ? workbuddyAccountId(credential) : '';
    } catch { return ''; }
  }

  function models() {
    return catalog.current().map((m) => ({
      id: m.id,
      name: m.name,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      supportsImages: m.supportsImages === true,
      reasoning: m.reasoning,
      creditMultiplier: typeof m.creditMultiplier === 'number' ? m.creditMultiplier : undefined,
      activityDiscount: m.activityDiscount,
    }));
  }

  // ---------------------------------------------------------------- OAuth
  function readJsonSafe(response) {
    return response.json().then((doc) => (typeof doc === 'object' && doc !== null && !Array.isArray(doc) ? doc : undefined)).catch(() => undefined);
  }
  function envelopeData(doc) {
    const data = doc?.['data'];
    return typeof data === 'object' && data !== null && !Array.isArray(data) ? data : {};
  }
  function firstString(source, keys) {
    for (const key of keys) {
      const value = source?.[key];
      if (typeof value === 'string' && value.trim() !== '') return value.trim();
      if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    }
    return '';
  }
  function optionalString(source, keys) {
    const value = firstString(source, keys);
    return value === '' ? undefined : value;
  }
  function expiryMs(source, absoluteKeys, ttlKeys) {
    for (const key of absoluteKeys) {
      const value = source?.[key];
      if (typeof value === 'number' && value > 0) return value > 0xe8d4a51000 ? value : value * 1e3;
      if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
        const parsed = Number(value);
        return parsed > 0xe8d4a51000 ? parsed : parsed * 1e3;
      }
    }
    for (const key of ttlKeys) {
      const value = source?.[key];
      if (typeof value === 'number' && value > 0) return Date.now() + value * 1e3;
    }
    return undefined;
  }
  function jwtIdentityOf(token) {
    const empty = { sub: '', nickname: '', uin: '', preferredUsername: '' };
    if (typeof token !== 'string') return empty;
    const parts = token.split('.');
    if (parts.length < 2) return empty;
    let parsed;
    try { parsed = JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString('utf8')); } catch { return empty; }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return empty;
    return {
      sub: firstString(parsed, ['sub', 'Sub']),
      nickname: firstString(parsed, ['nickname', 'NickName']),
      uin: firstString(parsed, ['uin', 'Uin']),
      preferredUsername: firstString(parsed, ['preferred_username', 'preferredUsername', 'PreferredUsername']),
    };
  }

  async function collectAccount(accessToken, tokenData) {
    const headers = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };
    const domain = firstString(tokenData, ['domain', 'Domain']);
    if (domain !== '') headers['X-Domain'] = domain;
    let profile = {};
    for (const profilePath of [`${API_PREFIX}/account`, `${API_PREFIX}/login/account`]) {
      try {
        const res = await fetch(`${BILLING_BASE[region]}${profilePath}`, { headers, signal: AbortSignal.timeout(30000) });
        const doc = await readJsonSafe(res);
        if (doc === undefined) continue;
        const candidate = envelopeData(doc);
        if (firstString(candidate, ['uid', 'Uid', 'userId', 'UserID']) === '') continue;
        profile = candidate;
        break;
      } catch {}
    }
    const jwt = jwtIdentityOf(accessToken);
    const uid = firstString(profile, ['uid', 'Uid', 'userId', 'UserID']) || jwt.sub;
    if (uid === '') throw new Error('无法识别这个账号：上游没有返回账号资料，登录令牌里也没有可用的身份信息，请稍后重试。');
    const nickname = optionalString(profile, ['nickname', 'NickName', 'ScreenName']) ?? optionalString(jwt, ['nickname']) ?? optionalString(jwt, ['preferredUsername']);
    const uin = optionalString(profile, ['uin', 'Uin']) ?? optionalString(jwt, ['uin']);
    const enterpriseId = optionalString(profile, ['enterpriseId', 'EnterpriseId']);
    const expiresAtMs = expiryMs(tokenData, ['expiresAt', 'expires_at'], ['expiresIn', 'expires_in']) ?? 0;
    const refreshExpiresAtMs = expiryMs(tokenData, ['refreshExpiresAt', 'refresh_expires_at'], ['refreshExpiresIn', 'refresh_expires_in']);
    return {
      accessToken,
      refreshToken: firstString(tokenData, ['refreshToken', 'refresh_token', 'RefreshToken']),
      expiresAtMs,
      ...(refreshExpiresAtMs === undefined ? {} : { refreshExpiresAtMs }),
      domain: domain !== '' ? domain : firstString(profile, ['domain', 'Domain']),
      uid,
      ...(nickname === undefined ? {} : { nickname }),
      ...(uin === undefined ? {} : { uin }),
      ...(enterpriseId === undefined ? {} : { enterpriseId }),
    };
  }

  async function loginStart() {
    const base = BILLING_BASE[region];
    let res;
    try {
      res = await fetch(`${base}${API_PREFIX}/auth/state?platform=workbuddy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(30000),
      });
    } catch (error) {
      return { error: `无法连接 ${base}：${String(error?.message ?? error)}` };
    }
    const doc = await readJsonSafe(res);
    if (doc === undefined) return { error: `登录服务返回了非 JSON（HTTP ${res.status}）` };
    const data = envelopeData(doc);
    const state = firstString(data, ['state', 'State']);
    if (state === '') return { error: `登录服务没有返回 state（HTTP ${res.status}）` };
    const authUrl = firstString(data, ['authUrl', 'auth_url', 'url', 'Url']) || `${base}/login?state=${encodeURIComponent(state)}`;
    const loginId = `wbo_${crypto.randomUUID().replace(/-/g, '')}`;
    sessions.set(loginId, { state, expiresAtMs: Date.now() + 600000, done: false });
    return { loginId, verificationUri: authUrl, expiresIn: 600 };
  }

  async function loginPoll(loginId) {
    const session = sessions.get(loginId);
    if (session === undefined) return { done: true, error: '登录会话不存在，请重新发起' };
    if (session.done) return { done: true, error: session.error || '登录会话已结束' };
    if (Date.now() > session.expiresAtMs) {
      session.done = true;
      session.error = '登录超时，请重新发起';
      sessions.delete(loginId);
      return { done: true, error: session.error };
    }
    const base = BILLING_BASE[region];
    let res;
    try {
      res = await fetch(`${base}${API_PREFIX}/auth/token?state=${encodeURIComponent(session.state)}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(30000),
      });
    } catch { return { done: false }; }
    const doc = await readJsonSafe(res);
    if (doc === undefined) return { done: false };
    const code = typeof doc['code'] === 'number' ? doc['code'] : -1;
    if (code !== 0 && code !== 200) return { done: false };
    const data = envelopeData(doc);
    const accessToken = firstString(data, ['accessToken', 'access_token', 'AccessToken']);
    if (accessToken === '') return { done: false };
    session.done = true;
    try {
      const credential = await collectAccount(accessToken, data);
      const id = await store.addOAuthAccount(credential);
      sessions.delete(loginId);
      refreshCatalog().catch((error) => log(`workbuddy-${region} catalog refresh after login failed: ${error?.message ?? error}`));
      return { done: true, account: { id, name: credential.nickname || credential.uin || credential.uid } };
    } catch (error) {
      session.error = String(error?.message ?? error);
      sessions.delete(loginId);
      return { done: true, error: session.error };
    }
  }

  async function status() {
    const list = await accounts().catch(() => []);
    const label = region === 'cn' ? 'WorkBuddy 国内' : 'WorkBuddy 国际';
    return {
      provider: providerId,
      region,
      accounts: list,
      catalog: { models: models().length, updatedAtMs: lastCatalogAt, error: catalogError },
      ui: {
        platform: 'workbuddy',
        platformLabel: 'WorkBuddy',
        tab: region === 'cn' ? '国内' : '国际',
        full: label,
        loginKind: 'workbuddy',
        singleAccount: false,
        checkin: true,
        quotaKind: 'credits',
        quotaHint: '',
        actions: ['login', 'refresh-token', 'refresh-catalog', 'sync-models'],
        modelTitle: '模型与倍率',
        modelUi: { contextBudget: true },
      },
    };
  }

  const CREDITS_TTL_MS = 60 * 1000;
  let creditsCache = { at: 0, accounts: null };
  let creditsPromise = null;
  const isAuthError = (message) => /http 401|auth rejection|unauthorized/i.test(String(message || ''));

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
            try {
              const credential = await store.credentialForUse(a.id);
              if (!credential) return { ...base, error: '未找到可用凭据', authExpired: true };
              let c;
              try {
                c = await client.fetchCredits(credential);
              } catch (error) {
                const firstMsg = String(error?.message ?? error);
                if (!isAuthError(firstMsg)) throw error;
                let renewed = null;
                try {
                  if (typeof store.renewCredentialForUse === 'function') renewed = await store.renewCredentialForUse(credential);
                } catch { renewed = null; }
                if (renewed && renewed.accessToken && renewed.accessToken !== credential.accessToken) {
                  c = await client.fetchCredits(renewed);
                } else {
                  return { ...base, error: firstMsg, authExpired: true };
                }
              }
              return {
                ...base,
                total: Math.max(0, Number(c.total) || 0),
                expiringSoon: Number(c.expiringSoon) || 0,
                ...(c.resettingSoon != null ? { resettingSoon: Number(c.resettingSoon) || 0 } : {}),
                ...(c.nearestExpiryMs != null ? { nearestExpiryMs: c.nearestExpiryMs } : {}),
                ...(c.nearestResetMs != null ? { nearestResetMs: c.nearestResetMs } : {}),
              };
            } catch (error) {
              const msg = String(error?.message ?? error);
              return { ...base, error: msg, ...(isAuthError(msg) ? { authExpired: true } : {}) };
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

  async function refreshNow() {
    const credential = await store.current();
    if (credential === undefined) throw new Error('workbuddy: 尚未登录，请先登录。');
    return store.refreshNow(credential);
  }

  function checkinSafe(error) {
    return String((error && error.message) || error || '')
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]')
      .slice(0, 240);
  }
  const isCheckinAuthError = (message) => /HTTP\s*401\b|\b401\b|unauthor|invalid[_ -]?grant|token.{0,12}(expired|invalid)|登录.{0,4}(失效|过期)/i.test(String(message || ''));
  const isCheckinAlready = (message) => /已签到|already|repeat|今日已签/i.test(String(message || ''));

  async function checkinAccount(accountId) {
    let credential;
    try { credential = await store.credentialForUse(accountId); }
    catch (error) { return { status: 'fail', message: `读取凭据失败：${checkinSafe(error)}` }; }
    if (!credential) return { status: 'fail', message: '未找到可用凭据' };
    const attempt = async (cred) => {
      const state = await client.fetchCheckinStatus(cred);
      if (!state.active) return { status: 'skip', message: '当前无签到活动' };
      if (state.todayCheckedIn) {
        return { status: 'already', message: '今日已签到', streak: Number(state.streakDays) || 0, reward: null };
      }
      const claim = await client.claimDailyCheckin(cred);
      return {
        status: 'success',
        message: '签到成功',
        reward: Number(claim.credit) || 0,
        streak: Number(claim.streakDays) || 0,
      };
    };
    try {
      return await attempt(credential);
    } catch (error) {
      const message = checkinSafe(error);
      if (isCheckinAlready(message)) return { status: 'already', message: '今日已签到' };
      if (isCheckinAuthError(message)) {
        try {
          const renewed = await store.renewCredentialForUse(credential, 'checkin');
          if (renewed && renewed.accessToken && renewed.accessToken !== credential.accessToken) {
            try { return await attempt(renewed); }
            catch (error2) {
              const message2 = checkinSafe(error2);
              if (isCheckinAlready(message2)) return { status: 'already', message: '今日已签到' };
              return { status: 'fail', message: message2 };
            }
          }
        } catch { /* refresh failed: report the original refusal */ }
      }
      return { status: 'fail', message };
    }
  }

  // ------------------------------------------------------------ 图片生成
  // 复用 connector 的媒体模型目录与生图 / 改图客户端（WorkBuddy 上游
  // /v2/images/generations、/v2/images/edits），按当前选中账号计费。
  const IMAGE_TAG_T2I = 'text-to-image';
  const IMAGE_TAG_I2I = 'image-to-image';
  const IMAGE_MODEL_NO_WATERMARK = 'hunyuan-image-v3.0';
  const DEFAULT_IMAGE_MODEL = { cn: 'hunyuan-image-alpha', global: 'hy-image-3.5' };

  function imageError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  async function imageCredential(accountId) {
    const list = await accounts().catch(() => []);
    let aid = accountId && list.some((a) => a.id === accountId) ? accountId : '';
    if (!aid) {
      const selected = list.find((a) => a.selected);
      aid = selected ? selected.id : (list[0] ? list[0].id : '');
    }
    let credential = null;
    if (aid) credential = await store.credentialForUse(aid).catch(() => null);
    if (!credential) credential = await store.current().catch(() => null);
    if (!credential) {
      throw imageError('NO_ACCOUNT', `workbuddy-${region}: 尚未登录账号，请先在「平台聚合」面板登录 WorkBuddy。`);
    }
    return { credential, accountId: aid || workbuddyAccountId(credential) };
  }

  async function imageModelList(accountId) {
    const { credential, accountId: aid } = await imageCredential(accountId);
    const raw = await client.fetchMediaModels(credential);
    const models = (Array.isArray(raw) ? raw : [])
      .filter((m) => Array.isArray(m.tags) && (m.tags.includes(IMAGE_TAG_T2I) || m.tags.includes(IMAGE_TAG_I2I)))
      .map((m) => ({ id: m.id, name: m.name || m.id, tags: m.tags.filter((t) => t === IMAGE_TAG_T2I || t === IMAGE_TAG_I2I) }));
    // 国内区官方 CLI 写死的无水印文生图模型（目录里没有它；只能文生图，改图会被上游静默忽略输入图）。
    if (region === 'cn' && models.some((m) => m.tags.includes(IMAGE_TAG_T2I)) && !models.some((m) => m.id === IMAGE_MODEL_NO_WATERMARK)) {
      models.push({ id: IMAGE_MODEL_NO_WATERMARK, name: 'Hunyuan Image v3.0', tags: [IMAGE_TAG_T2I] });
    }
    return { accountId: aid, models };
  }

  async function pickImageModel(tag, requested, accountId) {
    const wanted = requested ? String(requested).trim() : '';
    const { models } = await imageModelList(accountId);
    if (wanted) {
      const hit = models.find((m) => m.id === wanted);
      if (!hit) {
        throw imageError('INVALID_ARGS', `未知的媒体模型 ${wanted}；可用模型：${models.map((m) => m.id).join('、') || '（无）'}`);
      }
      if (!hit.tags.includes(tag)) {
        const usable = models.filter((m) => m.tags.includes(tag)).map((m) => m.id).join('、') || '（无）';
        throw imageError('INVALID_ARGS', `模型 ${wanted} 不支持该操作（需要 ${tag}）；可用模型：${usable}`);
      }
      return wanted;
    }
    const first = models.find((m) => m.tags.includes(tag));
    return first ? first.id : DEFAULT_IMAGE_MODEL[region];
  }

  async function generateImage({ prompt, model, size, accountId, signal } = {}) {
    const text = String(prompt || '').trim();
    if (!text) throw imageError('INVALID_ARGS', '缺少 prompt');
    const { credential, accountId: aid } = await imageCredential(accountId);
    const modelId = await pickImageModel(IMAGE_TAG_T2I, model, aid);
    const result = await client.generateImage(credential, {
      model: modelId,
      prompt: text,
      ...(size ? { size: String(size) } : {}),
    }, signal);
    if (result && typeof result.credit === 'number') creditsCache = { at: 0, accounts: null };
    log(`workbuddy-${region}: image generated model=${modelId} account=${String(aid).slice(0, 8)} credit=${result && result.credit != null ? result.credit : '?'}`);
    return { providerId, region, accountId: aid, model: modelId, ...result };
  }

  async function editImage({ prompt, model, size, image, accountId, signal } = {}) {
    const text = String(prompt || '').trim();
    if (!text) throw imageError('INVALID_ARGS', '缺少 prompt');
    const images = Array.isArray(image) ? image.filter((x) => typeof x === 'string' && x.trim() !== '') : [];
    if (!images.length) throw imageError('INVALID_ARGS', '缺少输入图：image 需为 data URL 数组');
    const { credential, accountId: aid } = await imageCredential(accountId);
    const modelId = await pickImageModel(IMAGE_TAG_I2I, model, aid);
    const result = await client.editImage(credential, {
      model: modelId,
      prompt: text,
      image: images,
      ...(size ? { size: String(size) } : {}),
    }, signal);
    if (result && typeof result.credit === 'number') creditsCache = { at: 0, accounts: null };
    log(`workbuddy-${region}: image edited model=${modelId} account=${String(aid).slice(0, 8)} credit=${result && result.credit != null ? result.credit : '?'}`);
    return { providerId, region, accountId: aid, model: modelId, ...result };
  }

  return {
    providerId,
    region,
    kind: 'workbuddy',
    store,
    client,
    catalog,
    shim,
    shimFor,
    shimToken: () => shim.token(),
    accounts,
    select,
    currentAccountId,
    models,
    refreshCatalog,
    refreshNow,
    checkinAccount,
    loginStart,
    loginPoll,
    status,
    credits,
    mediaModels: imageModelList,
    generateImage,
    editImage,
  };
}
