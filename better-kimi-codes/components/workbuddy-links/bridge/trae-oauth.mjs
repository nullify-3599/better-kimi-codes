// Browser OAuth login for Trae CN accounts managed by the bridge.
//
// Trae keeps ONE active login per account: signing the same account in
// elsewhere (or switching the account inside Trae IDE) revokes the previous
// access/refresh tokens. The IDE-derived accounts in cn.json therefore stop
// working as soon as the IDE switches accounts. To keep several accounts valid
// at once, the bridge signs each account in itself through Trae's native
// browser authorization flow, with a synthetic device identity per account
// (protocol cross-checked against smart-open/TraeWorkAssistant):
//
//   1. start: generate a synthetic device (EC P-256 keypair, 15-digit deviceId,
//      32-hex machineId), PKCE verifier/challenge and a login trace id, listen
//      on 127.0.0.1:<loopback>/authorize, return the authorization URL.
//   2. the browser signs in and redirects to the loopback URL with
//      authCodeInfo (AuthCode) + userInfo (UserID, ScreenName) + host.
//   3. exchange the AuthCode + CodeVerifier at /trae/api/v3/oauth/ExchangeToken
//      (DeviceInfo carries the synthetic device's public key), then read
//      GetUserInfo with GetUIDFusionInfo for the authoritative uid.
//   4. persist the credential into cn.json and the device into devices.json,
//      tied to the account id, so every later refresh signs with the same
//      device.
//
// A manual paste of the callback URL is accepted when the loopback listener
// cannot receive the redirect.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const DEFAULTS = {
  clientId: 'ono9krqynydwx5',
  pluginVersion: '2.3.83560',
  appVersion: '3.3.100',
  platformCode: 'IDE_PC',
  appId: '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8',
  host: 'https://api.trae.com.cn',
  loopbackPort: 17388,
};
const HOST_ALLOWLIST = ['api.trae.com.cn', 'api.trae.cn', 'api.trae.com'];
const LOOPBACK_PATH = '/authorize';
const LOGIN_TTL_MS = 5 * 60 * 1000;
const EXCHANGE_PATH = '/trae/api/v3/oauth/ExchangeToken';

function loadConfig(stateDir) {
  const cfg = { ...DEFAULTS };
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(stateDir, 'trae-oauth.json'), 'utf8'));
    if (raw && typeof raw === 'object') {
      for (const key of Object.keys(DEFAULTS)) {
        if (key === 'loopbackPort') {
          const port = Number(raw[key]);
          if (Number.isInteger(port) && port > 0 && port < 65536) cfg[key] = port;
        } else if (typeof raw[key] === 'string' && raw[key] !== '') {
          cfg[key] = raw[key];
        }
      }
    }
  } catch { /* optional override file */ }
  return cfg;
}

function normalizeHost(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return '';
    if (!HOST_ALLOWLIST.includes(url.hostname.toLowerCase())) return '';
    return url.origin;
  } catch {
    return '';
  }
}

function hostname() {
  return process.env.COMPUTERNAME || os.hostname() || 'Windows-PC';
}

function tokenFingerprint(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex').slice(0, 32);
}

function base64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pkcePair() {
  const verifier = crypto.randomBytes(32).toString('hex');
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

function createSyntheticDevice(cfg) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  let deviceId = String(1 + crypto.randomInt(9));
  for (let i = 0; i < 14; i += 1) deviceId += String(crypto.randomInt(10));
  const machineId = crypto.randomBytes(16).toString('hex');
  return {
    deviceId,
    machineId,
    deviceKeyPair: { privateKeyPEM: privateKey, publicKeyPEM: publicKey },
    deviceName: hostname(),
    deviceModel: '',
    deviceBrand: '',
    deviceCpu: '',
    osVersion: 'Windows',
    appVersion: cfg.appVersion,
    identitySource: 'oauth',
    createdAt: Date.now(),
  };
}

function buildLoginUrl({ cfg, device, traceId, challenge, redirectUri }) {
  const params = new URLSearchParams({
    login_version: '1',
    auth_from: 'trae',
    login_channel: 'native_ide',
    plugin_version: cfg.pluginVersion,
    auth_type: 'local',
    client_id: cfg.clientId,
    redirect: '0',
    login_trace_id: traceId,
    auth_callback_url: redirectUri,
    machine_id: device.machineId,
    device_id: device.deviceId,
    x_device_id: device.deviceId,
    x_machine_id: device.machineId,
    x_device_brand: hostname(),
    x_device_type: 'windows',
    x_os_version: 'Windows',
    x_env: '',
    x_app_version: cfg.appVersion,
    x_app_type: 'stable',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    channel_name: 'common',
  });
  return `https://www.trae.cn/authorization?${params.toString()}`;
}

function parseJsonLoose(raw) {
  if (typeof raw !== 'string' || raw === '') return undefined;
  try { return JSON.parse(raw); } catch { return undefined; }
}

function parseCallbackUrl(rawUrl) {
  let url;
  try { url = new URL(String(rawUrl || '').trim()); } catch { throw new Error('回调链接格式无效'); }
  const q = url.searchParams;
  const error = q.get('error') || q.get('error_description') || q.get('errMsg') || q.get('message');
  const authCodeInfo = parseJsonLoose(q.get('authCodeInfo') || '');
  const userInfo = parseJsonLoose(q.get('userInfo') || '');
  const authCode = typeof authCodeInfo?.AuthCode === 'string' ? authCodeInfo.AuthCode : '';
  const userId = q.get('userId') || q.get('user_id') || q.get('UserID') || (typeof userInfo?.UserID === 'string' ? userInfo.UserID : '');
  const userName = q.get('userName') || q.get('user_name') || q.get('nickname')
    || (typeof userInfo?.ScreenName === 'string' ? userInfo.ScreenName : '')
    || (typeof userInfo?.NickName === 'string' ? userInfo.NickName : '');
  const refreshTokenDirect = q.get('refreshToken') || q.get('refresh_token') || '';
  return {
    authCode,
    refreshTokenDirect,
    userId: String(userId || ''),
    userName: String(userName || ''),
    host: normalizeHost(q.get('host') || ''),
    userRegion: String(q.get('userRegion') || q.get('user_region') || 'CN'),
    trace: String(q.get('loginTraceID') || q.get('login_trace_id') || ''),
    error: error ? String(error) : '',
  };
}

function decodeJwtPayload(token) {
  try {
    const raw = String(token || '').replace(/^Cloud-IDE-JWT\s+/i, '').replace(/^Bearer\s+/i, '').trim();
    const part = raw.split('.')[1];
    if (!part) return undefined;
    return JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  } catch { return undefined; }
}

function volcanoError(doc) {
  const err = doc?.ResponseMetadata?.Error || doc?.Error;
  if (!err || typeof err !== 'object') return undefined;
  const code = String(err.Code ?? '');
  if (code === '' || code === '0') return undefined;
  return { code, message: String(err.Message ?? ''), standardCode: String(err.StandardCode ?? '') };
}

function parseTokenOutcome(doc, label) {
  const err = volcanoError(doc);
  if (err) throw new Error(`${label}: code=${err.code}${err.standardCode ? '/' + err.standardCode : ''} ${err.message}`.trim());
  const container = (doc && (doc.Result || doc.result || doc.data || doc.Data)) || doc || {};
  const pick = (source, keys) => {
    if (!source || typeof source !== 'object') return '';
    for (const key of keys) {
      const value = source[key];
      if (typeof value === 'string' && value !== '') return value;
    }
    return '';
  };
  const accessToken = pick(container, ['Token', 'AccessToken', 'access_token', 'token', 'Jwt', 'JWT']);
  const refreshToken = pick(container, ['RefreshToken', 'refresh_token']);
  if (accessToken === '') throw new Error(`${label}: 响应中未找到 Token`);
  let expiresAtMs = NaN;
  const expiry = container.TokenExpireAt ?? container.TokenExpiredAt ?? container.expiredAt;
  if (typeof expiry === 'number') expiresAtMs = expiry < 1e12 ? expiry * 1000 : expiry;
  else if (typeof expiry === 'string') {
    expiresAtMs = Date.parse(expiry);
    if (!Number.isFinite(expiresAtMs) && /^\d+$/.test(expiry)) expiresAtMs = Number(expiry) * (Number(expiry) < 1e12 ? 1000 : 1);
  }
  if (!Number.isFinite(expiresAtMs)) {
    const payload = decodeJwtPayload(accessToken);
    const exp = Number(payload?.exp);
    if (Number.isFinite(exp) && exp > 0) expiresAtMs = exp * 1000;
  }
  if (!Number.isFinite(expiresAtMs)) throw new Error(`${label}: 响应缺少令牌过期时间`);
  let refreshExpiresAtMs;
  const refreshExpiry = container.RefreshExpireAt ?? container.RefreshExpiredAt ?? container.refreshExpireAt;
  if (typeof refreshExpiry === 'number' && refreshExpiry > 0) refreshExpiresAtMs = refreshExpiry < 1e12 ? refreshExpiry * 1000 : refreshExpiry;
  else if (typeof refreshExpiry === 'string') {
    const parsed = Date.parse(refreshExpiry);
    if (Number.isFinite(parsed)) refreshExpiresAtMs = parsed;
    else if (/^\d+$/.test(refreshExpiry)) refreshExpiresAtMs = Number(refreshExpiry) * (Number(refreshExpiry) < 1e12 ? 1000 : 1);
  }
  return {
    accessToken,
    ...(refreshToken === '' ? {} : { refreshToken }),
    expiresAtMs,
    ...(refreshExpiresAtMs === undefined ? {} : { refreshExpiresAtMs }),
  };
}

async function postJson(url, headers, body, timeoutMs = 30000) {
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  const doc = parseJsonLoose(text);
  return { response, text, doc };
}

function oauthHeaders(cfg, device) {
  return {
    'content-type': 'application/json',
    accept: '*/*',
    'x-device-id': device.deviceId,
    'x-app-id': cfg.appId,
    'x-platform-code': cfg.platformCode,
    'x-cloudide-token': '',
  };
}

async function exchangeAuthCode({ cfg, code, verifier, device, host }) {
  const apiHost = host || cfg.host;
  const payload = {
    ClientID: cfg.clientId,
    AuthCode: code,
    CodeVerifier: verifier,
    DeviceInfo: {
      DeviceID: device.deviceId,
      MachineID: device.machineId,
      PlatformCode: cfg.platformCode,
      DeviceType: 'PC',
      DeviceName: '',
      DeviceModel: '',
      ClientVersion: cfg.appVersion,
      DevicePublicKey: device.deviceKeyPair.publicKeyPEM,
      DeviceBrand: '',
      DeviceCPU: '',
      OSInfo: '',
      OSVersion: '',
    },
    IDEVersion: cfg.appVersion,
  };
  const { response, text, doc } = await postJson(`${apiHost}${EXCHANGE_PATH}`, oauthHeaders(cfg, device), payload);
  if (!response.ok) throw new Error(`AuthCode 交换失败（HTTP ${response.status}）：${text.slice(0, 200)}`);
  if (!doc) throw new Error('AuthCode 交换响应不是 JSON');
  return parseTokenOutcome(doc, 'AuthCode 交换');
}

function parseUidFusion(doc) {
  const envelope = doc?.data || doc?.result || doc?.Result || doc;
  const nodes = [envelope, envelope?.UIDFusionInfo, envelope?.UidFusionInfo, envelope?.uid_fusion_info, doc, doc?.UIDFusionInfo, doc?.UidFusionInfo, doc?.uid_fusion_info];
  const str = (source, keys) => {
    if (!source || typeof source !== 'object') return undefined;
    for (const key of keys) {
      const value = source[key];
      if (typeof value === 'string' && value !== '') return value;
    }
    return undefined;
  };
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const oldUid = str(node, ['OldUID', 'old_uid', 'OldUid']);
    const newUid = str(node, ['NewUID', 'new_uid', 'NewUid']);
    const businessUid = str(node, ['BusinessUID', 'business_uid', 'BusinessUid']);
    const businessStatusRaw = node.BusinessStatus ?? node.business_status;
    const businessStatus = typeof businessStatusRaw === 'number' && Number.isFinite(businessStatusRaw) ? businessStatusRaw : undefined;
    if (oldUid || newUid || businessUid) {
      return {
        ...(oldUid ? { oldUid } : {}),
        ...(newUid ? { newUid } : {}),
        ...(businessUid ? { businessUid } : {}),
        ...(businessStatus === undefined ? {} : { businessStatus }),
      };
    }
  }
  return undefined;
}

async function fetchUserInfo(accessToken, cfg) {
  const raw = String(accessToken || '').replace(/^Cloud-IDE-JWT\s+/i, '').replace(/^Bearer\s+/i, '').trim();
  const hosts = ['https://api.trae.com.cn', 'https://api.trae.cn', cfg.host];
  const seen = new Set();
  for (const host of hosts) {
    if (seen.has(host)) continue;
    seen.add(host);
    try {
      const { response, doc } = await postJson(`${host}/cloudide/api/v3/trae/GetUserInfo`, {
        'content-type': 'application/json',
        accept: '*/*',
        'x-cloudide-token': raw,
      }, { GetUIDFusionInfo: true }, 20000);
      if (!response.ok || !doc) continue;
      const envelope = doc.data || doc.result || doc.Result || doc;
      const userId = envelope?.user_id ?? envelope?.UserID ?? envelope?.userId;
      const name = envelope?.name ?? envelope?.user_name ?? envelope?.userName ?? envelope?.nickname;
      const uidFusionInfo = parseUidFusion(doc);
      return {
        userId: typeof userId === 'string' ? userId : '',
        name: typeof name === 'string' ? name : '',
        ...(uidFusionInfo ? { uidFusionInfo } : {}),
      };
    } catch { /* try next host */ }
  }
  return undefined;
}

export function derToP1363(der, size = 32) {
  let offset = 2;
  if (der[1] & 0x80) offset += der[1] & 0x7f;
  if (der[offset] !== 0x02) throw new Error('invalid DER signature');
  const rLen = der[offset + 1];
  const r = der.subarray(offset + 2, offset + 2 + rLen);
  offset += 2 + rLen;
  if (der[offset] !== 0x02) throw new Error('invalid DER signature');
  const sLen = der[offset + 1];
  const s = der.subarray(offset + 2, offset + 2 + sLen);
  const pad = (value) => {
    let v = Buffer.from(value);
    while (v.length > 0 && v[0] === 0) v = v.subarray(1);
    if (v.length > size) v = v.subarray(v.length - size);
    return Buffer.concat([Buffer.alloc(size - v.length), v]);
  };
  return Buffer.concat([pad(r), pad(s)]);
}

function signDeviceProof({ device, pathName, clientId, token, format = 'p1363' }) {
  const timestamp = Math.floor(Date.now() / 1000);
  const nonce = crypto.randomBytes(16).toString('hex');
  const message = ['POST', pathName, clientId, token, String(timestamp), nonce].join('\n');
  const der = crypto.sign('sha256', Buffer.from(message), device.deviceKeyPair.privateKeyPEM);
  const signature = format === 'der' ? der : derToP1363(der);
  return { Signature: signature.toString('base64'), Timestamp: timestamp, Nonce: nonce };
}

export async function refreshOAuthCredential(credential, device, { log, stateDir } = {}) {
  if (!credential?.refreshToken) throw new Error('trae: 缺少 refresh token');
  const cfg = loadConfig(stateDir || '');
  const hosts = [cfg.host, 'https://api.trae.cn'].filter((v, i, a) => v && a.indexOf(v) === i);
  const attempts = [];
  for (const host of hosts) {
    for (const format of ['p1363', 'der']) {
      const payload = {
        ClientID: cfg.clientId,
        RefreshToken: credential.refreshToken,
        DeviceID: device.deviceId,
        PlatformCode: cfg.platformCode,
        DeviceProof: signDeviceProof({ device, pathName: EXCHANGE_PATH, clientId: cfg.clientId, token: credential.refreshToken, format }),
      };
      try {
        const { response, text, doc } = await postJson(`${host}${EXCHANGE_PATH}`, oauthHeaders(cfg, device), payload);
        if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 160)}`);
        if (!doc) throw new Error('响应不是 JSON');
        return parseTokenOutcome(doc, 'Trae OAuth 设备续期');
      } catch (error) {
        attempts.push(`${host}${EXCHANGE_PATH}(${format}): ${error?.message ?? error}`);
      }
    }
  }
  if (typeof log === 'function') log(`trae: OAuth 设备续期失败 ${attempts.join('; ')}`);
  throw new Error(`Trae OAuth 设备续期失败 — ${attempts.join('; ')}`);
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function respondHtml(res, status, title, detail) {
  const safeTitle = escapeHtml(title);
  const safeDetail = escapeHtml(detail);
  const body = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${safeTitle}</title>` +
    '<style>html,body{height:100%;margin:0;font-family:system-ui,"Microsoft YaHei",sans-serif;background:#f6f7f9;color:#1f2329}' +
    'main{height:100%;display:flex;align-items:center;justify-content:center}' +
    '.card{background:#fff;border-radius:12px;padding:28px 36px;box-shadow:0 6px 24px rgba(0,0,0,.08);max-width:520px;text-align:center}' +
    'h1{font-size:19px;margin:0 0 8px}p{font-size:13px;color:#646a73;margin:0;word-break:break-word}</style></head>' +
    `<body><main><div class="card"><h1>${safeTitle}</h1><p>${safeDetail}</p></div></main></body></html>`;
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(body), connection: 'close' });
  res.end(body);
}

function openBrowser(url, { private: usePrivate = false } = {}) {
  if (usePrivate) {
    const candidates = [
      [process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'), '--incognito'],
      [process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'), '--incognito'],
      [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'), '--incognito'],
      [process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'), '--inprivate'],
      [process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), '--inprivate'],
    ];
    for (const [exe, flag] of candidates) {
      if (!exe || !fs.existsSync(exe)) continue;
      try {
        const child = spawn(exe, [flag, '--new-window', url], { detached: true, stdio: 'ignore', windowsHide: true });
        child.on('error', () => {});
        child.unref();
        return true;
      } catch { /* try next */ }
    }
  }
  try {
    let child;
    if (process.platform === 'win32') child = spawn('rundll32', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true });
    else if (process.platform === 'darwin') child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    else child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch { return false; }
}

export function createTraeOAuthLogin({
  stateDir, log, traeAccountId, devicesDoc, saveDevices,
  loadOwnCredentials, writeOwnCredentials, onAccountSaved,
}) {
  let pending = null;

  function closeListener(session) {
    if (!session) return;
    if (session.timer) { clearTimeout(session.timer); session.timer = null; }
    if (session.server) {
      try { session.server.close(); } catch { /* already closed */ }
      try { session.server.closeAllConnections?.(); } catch { /* optional */ }
      session.server = null;
    }
  }

  function stopPending(reason = '') {
    if (!pending) return;
    log(`trae: 关闭待完成登录会话 ${pending.loginId.slice(0, 8)}（${reason || 'replace'}）`);
    closeListener(pending);
    pending = null;
  }

  async function listen(server, port) {
    return new Promise((resolve, reject) => {
      const onError = (error) => { server.removeListener('listening', onListening); reject(error); };
      const onListening = () => { server.removeListener('error', onError); resolve(); };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });
  }

  async function startListener(session, cfg) {
    let lastError;
    for (let offset = 0; offset < 8; offset += 1) {
      const port = cfg.loopbackPort + offset;
      const server = http.createServer((req, res) => { handleLoopback(session, req, res).catch(() => { try { res.destroy(); } catch {} }); });
      try {
        await listen(server, port);
        session.server = server;
        session.port = port;
        return port;
      } catch (error) {
        lastError = error;
        try { server.close(); } catch {}
        if (error?.code !== 'EADDRINUSE') break;
      }
    }
    throw lastError || new Error('无法监听本机回环端口');
  }

  async function handleLoopback(session, req, res) {
    let url;
    try { url = new URL(req.url || '/', `http://127.0.0.1:${session.port || 0}`); } catch { return respondHtml(res, 400, '请求无效', '无法解析回调请求'); }
    if (url.pathname !== LOOPBACK_PATH) return respondHtml(res, 404, '未找到', '这不是登录回调地址');
    log(`trae: 收到登录回调（当前会话 ${pending ? (pending === session ? pending.loginId.slice(0, 8) : '已替换') : '无'}，状态 ${session.status}）`);
    if (pending !== session) return respondHtml(res, 410, '登录会话已失效', '请回到 Kimi Code 重新点击「浏览器登录」');
    if (session.status === 'ok') return respondHtml(res, 200, '登录已完成', '可以关闭此页面，回到 Kimi Code 查看。');
    if (session.status === 'exchanging') return respondHtml(res, 200, '正在完成登录', '请稍候，完成后回到 Kimi Code 查看。');
    session.status = 'exchanging';
    session.lastError = '';
    try {
      const account = await completeCallback(session, url.toString(), { fromLoopback: true });
      session.status = 'ok';
      session.account = account;
      respondHtml(res, 200, '登录成功', `已添加/更新 Trae 账号：${account.name || account.id}。可以关闭此页面，回到 Kimi Code 查看。`);
    } catch (error) {
      session.status = 'pending';
      session.lastError = String(error?.message ?? error);
      respondHtml(res, 400, '登录失败', session.lastError);
    } finally {
      if (session.status !== 'pending') {
        session.timer && clearTimeout(session.timer);
        session.timer = null;
        setTimeout(() => { if (pending === session) closeListener(session); }, 500).unref?.();
      }
    }
  }

  async function completeCallback(session, callbackUrl, { fromLoopback } = {}) {
    const parsed = parseCallbackUrl(callbackUrl);
    if (parsed.error) throw new Error(`授权页返回错误：${parsed.error}`);
    if (session.traceId && parsed.trace && parsed.trace !== session.traceId) {
      throw new Error('loginTraceID 不匹配：该回调链接不属于本次登录请求');
    }
    if (!parsed.authCode && !parsed.refreshTokenDirect) throw new Error('回调链接中缺少 authCodeInfo');
    const cfg = session.cfg;
    let outcome;
    if (parsed.authCode) {
      outcome = await exchangeAuthCode({ cfg, code: parsed.authCode, verifier: session.verifier, device: session.device, host: parsed.host || cfg.host });
    } else {
      // Old direct-refresh-token callback: treat it like a refresh exchange on this device.
      outcome = await refreshOAuthCredential(
        { refreshToken: parsed.refreshTokenDirect },
        session.device,
        { log, stateDir: session.stateDir },
      );
    }
    const info = await fetchUserInfo(outcome.accessToken, cfg);
    const userId = info?.userId || parsed.userId || '';
    if (!userId && !info?.name && !parsed.userName) throw new Error('登录响应缺少用户信息');
    const accountName = info?.name || parsed.userName || userId || 'Trae 账号';
    const credential = {
      accessToken: outcome.accessToken,
      ...(outcome.refreshToken ? { refreshToken: outcome.refreshToken } : {}),
      userId,
      accountName,
      host: parsed.host || cfg.host,
      userRegion: parsed.userRegion || 'CN',
      ...(info?.uidFusionInfo ? { uidFusionInfo: info.uidFusionInfo } : {}),
      expiresAtMs: outcome.expiresAtMs,
      ...(outcome.refreshExpiresAtMs === undefined ? {} : { refreshExpiresAtMs: outcome.refreshExpiresAtMs }),
      edition: 'cn',
      source: 'dsh',
    };
    if (!credential.refreshToken) throw new Error('登录响应缺少 refreshToken，无法长期保持登录');
    const accountId = traeAccountId(credential);
    const own = loadOwnCredentials();
    const index = own.findIndex((item) => traeAccountId(item) === accountId);
    const merged = index >= 0;
    if (merged) own[index] = credential; else own.push(credential);
    writeOwnCredentials(own);

    const device = {
      ...session.device,
      identitySource: 'oauth',
      bridgedFingerprint: tokenFingerprint(credential.refreshToken),
      bridgedAt: Date.now(),
    };
    delete device.failedFingerprint;
    delete device.failedError;
    devicesDoc.devices[accountId] = device;
    saveDevices();

    log(`trae: ${accountName} 浏览器登录成功（${merged ? '更新已有账号' : '新增账号'} ${accountId.slice(0, 8)}，设备 ${device.deviceId}）`);
    try { onAccountSaved?.(credential, { accountId, merged }); } catch {}
    return { id: accountId, name: accountName, merged };
  }

  async function start(options = {}) {
    stopPending('new login');
    const usePrivate = options && options.private === true;
    const cfg = loadConfig(stateDir);
    const loginId = crypto.randomBytes(12).toString('hex');
    const traceId = crypto.randomBytes(16).toString('hex');
    const { verifier, challenge } = pkcePair();
    const device = createSyntheticDevice(cfg);
    const session = {
      loginId,
      traceId,
      verifier,
      device,
      cfg,
      stateDir,
      status: 'pending',
      startedAt: Date.now(),
      server: null,
      timer: null,
      port: 0,
    };
    const port = await startListener(session, cfg);
    session.redirectUri = `http://127.0.0.1:${port}${LOOPBACK_PATH}`;
    const url = buildLoginUrl({ cfg, device, traceId, challenge, redirectUri: session.redirectUri });
    session.url = url;
    pending = session;
    session.timer = setTimeout(() => {
      if (pending !== session || session.status !== 'pending') return;
      session.status = 'error';
      session.error = '登录超时（5 分钟），请重新点击「浏览器登录」';
      closeListener(session);
      log(`trae: 浏览器登录超时（${session.loginId.slice(0, 8)}）`);
    }, LOGIN_TTL_MS);
    session.timer.unref?.();
    if (process.env.WORKBUDDY_LINKS_NO_BROWSER !== '1') openBrowser(url, { private: usePrivate });
    log(`trae: 已生成浏览器登录链接（${usePrivate ? '无痕窗口' : '默认浏览器'}，回环 ${session.redirectUri}，loginId ${loginId.slice(0, 8)}）`);
    return { loginId, verificationUri: url, redirectUri: session.redirectUri, expiresAtMs: session.startedAt + LOGIN_TTL_MS };
  }

  function poll(loginId) {
    const session = pending;
    if (!session || session.loginId !== loginId) {
      if (loginId) log(`trae: 登录轮询未命中会话 loginId ${String(loginId).slice(0, 8)}（当前 ${session ? session.loginId.slice(0, 8) : '无'}）`);
      return { done: true, error: '登录会话不存在，请重新发起' };
    }
    if (session.status === 'pending' || session.status === 'exchanging') {
      return { done: false, ...(session.lastError ? { hint: session.lastError } : {}) };
    }
    const result = session.status === 'ok'
      ? { done: true, account: session.account }
      : { done: true, error: session.error || '登录失败' };
    if (session.status === 'ok') pending = null;
    return result;
  }

  function cancel(loginId) {
    log(`trae: 请求取消登录 loginId ${String(loginId || '').slice(0, 8) || '(空)'}`);
    if (pending && (!loginId || pending.loginId === loginId)) {
      if (pending.status === 'pending') { pending.status = 'error'; pending.error = '已取消登录'; }
      stopPending('cancel');
    }
    return { ok: true };
  }

  async function callback(loginId, callbackUrl) {
    const session = pending;
    if (!session || (loginId && session.loginId !== loginId)) return { ok: false, error: '登录会话不存在或已结束，请重新点击「浏览器登录」' };
    if (session.status === 'ok') return { ok: true, account: session.account };
    if (session.status !== 'pending') return { ok: false, error: session.error || '登录会话已结束' };
    session.status = 'exchanging';
    session.lastError = '';
    try {
      const account = await completeCallback(session, callbackUrl, { fromLoopback: false });
      session.status = 'ok';
      session.account = account;
      closeListener(session);
      return { ok: true, account };
    } catch (error) {
      session.status = 'pending';
      session.lastError = String(error?.message ?? error);
      return { ok: false, error: session.lastError };
    }
  }

  return { start, poll, cancel, callback };
}
