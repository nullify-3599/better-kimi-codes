// Local bridge server for the workbuddy-links Kimi Code plugin.
//
// Listens on 127.0.0.1:<PORT> only. Two surfaces:
//   /<provider>/v1/*   OpenAI-compatible proxy
//   /api/*             management API used by the injected desktop sidebar panel
//
// Auth: a per-install bearer token in state.json. The injected desktop panel
// obtains it from GET /api/panel-token (loopback origins only).
import http from 'node:http';
import { Readable } from 'node:stream';
import {
  loadState, saveState, log, PORT, HOST, STATE_DIR,
  isAllowedHost, hostOfRequest, ensureStateDir,
} from './config.mjs';
import { createWorkBuddyProvider } from './workbuddy.mjs';
import { createTraeProvider } from './trae.mjs';
import { createOpencodeProvider, createOpencodeCatalog, OPENCODE_CHANNEL_IDS } from './opencode.mjs';
import { createCheckinManager } from './checkin.mjs';
import { buildConfigBlock, writeConfigBlock, displayNameOf, PROVIDERS, PLATFORMS } from './sync.mjs';

const state = loadState();
const providers = {};
let checkinManager = null;

// In-flight model requests per provider/account, used by the account picker
// to mark accounts that currently have work in progress.
const activeAccountCounts = new Map();
function accountKey(providerId, accountId) {
  return `${providerId}\0${accountId}`;
}
function trackActiveAccount(providerId, accountId) {
  if (!providerId || !accountId) return null;
  const key = accountKey(providerId, accountId);
  activeAccountCounts.set(key, (activeAccountCounts.get(key) || 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (activeAccountCounts.get(key) || 0) - 1;
    if (next > 0) activeAccountCounts.set(key, next);
    else activeAccountCounts.delete(key);
  };
}
function activeAccountsList() {
  return [...activeAccountCounts.entries()].map(([key, count]) => {
    const i = key.indexOf('\0');
    return { provider: key.slice(0, i), accountId: key.slice(i + 1), count };
  });
}

// --watch-pid <pid>: exit when that process (the Kimi Code main process that
// started us) is gone, so closing Kimi Code also closes the bridge.
const watchArg = process.argv.indexOf('--watch-pid');
const watchPid = watchArg >= 0 ? Number(process.argv[watchArg + 1]) : 0;
function startWatching() {
  if (!Number.isInteger(watchPid) || watchPid <= 0 || watchPid === process.pid) return;
  const check = () => {
    try {
      process.kill(watchPid, 0);
    } catch (error) {
      if (error && error.code === 'EPERM') return; // alive, but we may not signal it
      log(`watched process ${watchPid} exited; shutting down bridge`);
      process.exit(0);
    }
  };
  const timer = setInterval(check, 3000);
  timer.unref?.();
  check();
}

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

function bearerOk(req) {
  const raw = String(req.headers.authorization || '');
  const m = /^Bearer\s+(.+)$/i.exec(raw);
  return m !== null && m[1].trim() === state.token;
}

async function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('request body too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function allowedOrigin(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw === 'app://renderer') return raw;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return '';
    return url.origin;
  } catch {
    return '';
  }
}

function originForbidden(req) {
  const origin = req.headers.origin;
  if (origin === undefined) return false;
  return !allowedOrigin(origin);
}

function applyCors(req, res) {
  const origin = allowedOrigin(req.headers.origin);
  if (!origin) return '';
  res.setHeader('access-control-allow-origin', origin);
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  res.setHeader('access-control-allow-headers', 'authorization, content-type');
  res.setHeader('access-control-max-age', '600');
  res.setHeader('vary', 'origin');
  if (req.headers['access-control-request-private-network'] === 'true') {
    res.setHeader('access-control-allow-private-network', 'true');
  }
  return origin;
}

// ------------------------------------------------------- free-model quota
// WorkBuddy free models answer every usage chunk with
//   usage.quota = { model, percent, reset_at, shared_models }
// (paid models carry quota: null). We record the latest reading per
// provider/model so the panel can mark a free model whose quota is used up.
let freeQuotaSaveTimer = null;
function scheduleStateSave() {
  if (freeQuotaSaveTimer) return;
  freeQuotaSaveTimer = setTimeout(() => {
    freeQuotaSaveTimer = null;
    try { saveState(state); } catch (error) { log(`saveState failed: ${error?.message ?? error}`); }
  }, 1500);
  freeQuotaSaveTimer.unref?.();
}

function recordFreeQuota(providerId, accountId, fallbackModel, quota) {
  if (!accountId || !quota || typeof quota !== 'object') return;
  const rawModel = quota.model || fallbackModel || '';
  const modelId = String(rawModel).split('/').pop().trim();
  const percentRaw = Number(quota.percent);
  if (!modelId || !Number.isFinite(percentRaw)) return;
  const percent = Math.max(0, Math.min(100, percentRaw));
  const resetRaw = Number(quota.reset_at);
  const resetAtMs = Number.isFinite(resetRaw) && resetRaw > 0 ? (resetRaw < 1e12 ? resetRaw * 1000 : resetRaw) : 0;
  const shared = Array.isArray(quota.shared_models)
    ? quota.shared_models.filter((x) => typeof x === 'string' && x && x !== modelId)
    : [];
  const bucket = state.freeQuota[providerId] || (state.freeQuota[providerId] = {});
  const map = bucket[accountId] || (bucket[accountId] = {});
  const prev = map[modelId];
  if (prev && prev.percent === percent && prev.resetAtMs === resetAtMs) return;
  const entry = { percent, resetAtMs, updatedAt: Date.now(), ...(shared.length ? { sharedModels: shared } : {}) };
  map[modelId] = entry;
  for (const sid of shared) map[sid] = { ...entry, sharedModels: shared };
  scheduleStateSave();
  log(`free quota ${providerId}/${String(accountId).slice(0, 8)}/${modelId}: ${percent}%${resetAtMs ? ` (reset ${new Date(resetAtMs).toISOString()})` : ''}`);
}

function clearAccountQuota(providerId, accountId) {
  if (!accountId) return;
  const bucket = state.freeQuota[providerId];
  if (!bucket || typeof bucket !== 'object' || !bucket[accountId]) return;
  delete bucket[accountId];
  scheduleStateSave();
}

function harvestQuota(provider, accountId, fallbackModel, usage) {
  const quota = usage && typeof usage === 'object' ? usage.quota : undefined;
  if (quota && typeof quota === 'object') recordFreeQuota(provider.providerId, accountId, fallbackModel, quota);
}

function harvestQuotaFromDoc(provider, accountId, fallbackModel, doc) {
  if (!doc || typeof doc !== 'object') return;
  for (const usage of [doc.usage, doc.data && doc.data.usage, doc.result && doc.result.usage]) {
    if (usage && typeof usage === 'object' && usage.quota) recordFreeQuota(provider.providerId, accountId, fallbackModel, usage.quota);
  }
  const direct = doc.quota || (doc.data && doc.data.quota) || (doc.result && doc.result.quota);
  if (direct && typeof direct === 'object' && typeof direct.percent === 'number') recordFreeQuota(provider.providerId, accountId, fallbackModel, direct);
}

const FREE_QUOTA_ERROR_RES = [
  /(?:免费额度|free\s*(?:model\s*)?quota|免额)[\s\S]{0,80}(?:用完|用尽|已满|耗尽|达到上限|超限|exceed|exhaust|used\s*up|reached|limit)/i,
  /(?:用完|用尽|已满|耗尽|达到上限|超限|exceed|exhaust|used\s*up|reached)[\s\S]{0,30}(?:免费额度|free\s*(?:model\s*)?quota)/i,
  /usage\s+exceeds?\s+(?:frequency|usage|model)?\s*limit/i,
];
const RESET_AT_RE = /(?:reset\s+at|将在)\s*[:：]?\s*(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*\(?\s*UTC\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?\s*\)?)?/i;

function parseResetAtFromText(text) {
  const m = RESET_AT_RE.exec(String(text || ''));
  if (!m) return 0;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  const h = Number(m[4]);
  const mi = Number(m[5]);
  const sec = Number(m[6] || 0);
  if (!m[7]) return new Date(y, mo, d, h, mi, sec).getTime();
  const sign = m[7] === '-' ? -1 : 1;
  const offMin = sign * (Number(m[8]) * 60 + Number(m[9] || 0));
  return Date.UTC(y, mo, d, h, mi, sec) - offMin * 60000;
}

function businessCodesOfDoc(doc) {
  if (!doc || typeof doc !== 'object') return [];
  const out = [];
  for (const v of [doc.code, doc.Code, doc.error && doc.error.code, doc.data && doc.data.code, doc.result && doc.result.code]) {
    if (typeof v === 'number' || (typeof v === 'string' && v !== '')) out.push(String(v));
  }
  return out;
}

function maybeRecordFreeQuotaError(provider, accountId, requestModel, doc, rawText) {
  if (!accountId) return;
  const text = String(rawText || '');
  const codes = businessCodesOfDoc(doc);
  const quotaWording = FREE_QUOTA_ERROR_RES.some((re) => re.test(text));
  // 6004 = WorkBuddy per-account model quota exhaustion (carries a reset time),
  // returned instead of usage.quota=100% when a free model's quota is spent.
  const code6004 = codes.includes('6004') || /\bcode[\s:：]*6004\b/i.test(text);
  if (!code6004 && !quotaWording) return;
  let freeModels;
  try { freeModels = new Set(provider.models().filter((m) => m.creditMultiplier === 0).map((m) => m.id)); } catch { return; }
  if (freeModels.size === 0) return;
  const candidates = [
    requestModel,
    doc && doc.model,
    doc && doc.data && doc.data.model,
    doc && doc.error && doc.error.model,
  ].filter((x) => typeof x === 'string' && x !== '').map((x) => String(x).split('/').pop());
  const ids = [...new Set(candidates.filter((m) => freeModels.has(m)))];
  if (ids.length === 0) return;
  const resetAtMs = parseResetAtFromText(text);
  const quota = { model: ids[0], percent: 100, ...(resetAtMs > 0 ? { reset_at: Math.floor(resetAtMs / 1000) } : {}) };
  for (const id of ids) recordFreeQuota(provider.providerId, accountId, id, { ...quota, model: id });
  log(`free quota ${provider.providerId}/${String(accountId).slice(0, 8)}: 错误响应显示免费额度已用完（${ids.join(', ')}${code6004 ? '，code 6004' : ''}${resetAtMs > 0 ? `，重置 ${new Date(resetAtMs).toISOString()}` : ''}）`);
}

function extendedSetOf(providerId) {
  const ids = state.extendedContext && state.extendedContext[providerId];
  return new Set(Array.isArray(ids) ? ids : []);
}

function contextBudgetsOf(providerId) {
  const bucket = state.contextBudgets && state.contextBudgets[providerId];
  if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) return {};
  const out = {};
  for (const [modelId, value] of Object.entries(bucket)) {
    const n = Math.round(Number(value) || 0);
    if (modelId && n > 0) out[modelId] = n;
  }
  return out;
}

function decorateModels(providerId, models) {
  const ext = extendedSetOf(providerId);
  const budgets = contextBudgetsOf(providerId);
  return (Array.isArray(models) ? models : []).map((m) => ({
    ...m,
    ...(providerId === 'trae-cn' && typeof m.maxContextWindow === 'number' && m.maxContextWindow > (m.contextWindow || 0)
      ? { supportsExtendedContext: true }
      : {}),
    extendedContext: ext.has(m.id),
    ...(providerId.startsWith('workbuddy') && typeof m.contextWindow === 'number' && m.contextWindow > 200000
      ? { supportsContextBudget: true, contextBudget: budgets[m.id] || 0 }
      : {}),
  }));
}

// Rewrite the workbuddy-links block in ~/.kimi-code/config.toml from the
// bridge's current catalogs. The model display_name carries the consumption
// multiplier, so this is what makes the Kimi Code model picker show it.
// Providers with a default-on subset (OpenCode channels default to free models
// only) report the ids that should be treated as disabled until the user saves
// an explicit selection.
function disabledIdsOf(providerId) {
  const explicit = state.disabledModels && state.disabledModels[providerId];
  if (Array.isArray(explicit)) return explicit;
  const p = providers[providerId];
  if (p && typeof p.defaultDisabledModels === 'function') {
    try { return p.defaultDisabledModels(); } catch { return []; }
  }
  return [];
}

function syncConfig() {
  try {
    const modelsByProvider = {};
    for (const p of PROVIDERS) {
      const provider = providers[p.id];
      if (!provider) continue;
      const disabled = new Set(disabledIdsOf(p.id));
      modelsByProvider[p.id] = decorateModels(p.id, provider.models()).filter((m) => !disabled.has(m.id));
    }
    const wrote = writeConfigBlock(buildConfigBlock({ modelsByProvider, token: state.token }));
    if (wrote) log('config.toml model block updated (display names include consumption multiplier)');
    return wrote;
  } catch (error) {
    log(`syncConfig failed: ${error?.message ?? error}`);
    return false;
  }
}

function aggregateSse(text) {
  const out = { id: '', created: 0, model: '', content: '', reasoning: '', toolCalls: [], finish: null, usage: undefined, error: undefined };
  for (const rawLine of String(text).split('\n')) {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (payload === '' || payload === '[DONE]') continue;
    let chunk;
    try { chunk = JSON.parse(payload); } catch { continue; }
    if (chunk.error) { out.error = chunk.error; continue; }
    if (chunk.id) out.id = chunk.id;
    if (chunk.created) out.created = chunk.created;
    if (chunk.model) out.model = chunk.model;
    if (chunk.usage) out.usage = chunk.usage;
    const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
    if (!choice) continue;
    if (choice.finish_reason) out.finish = choice.finish_reason;
    const delta = choice.delta || choice.message || {};
    if (typeof delta.content === 'string') out.content += delta.content;
    if (typeof delta.reasoning_content === 'string') out.reasoning += delta.reasoning_content;
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        const cur = out.toolCalls[idx] || (out.toolCalls[idx] = { id: '', type: 'function', function: { name: '', arguments: '' } });
        if (tc.id) cur.id = tc.id;
        if (tc.type) cur.type = tc.type;
        if (tc.function?.name) cur.function.name += tc.function.name;
        if (tc.function?.arguments) cur.function.arguments += tc.function.arguments;
      }
    }
  }
  return out;
}

function completionFromSse(agg) {
  const message = { role: 'assistant', content: agg.content || null };
  if (agg.reasoning) message.reasoning_content = agg.reasoning;
  const tcs = agg.toolCalls.filter(Boolean);
  if (tcs.length) {
    message.tool_calls = tcs.map((tc, i) => ({
      id: tc.id || `call_${i}`,
      type: tc.type || 'function',
      function: { name: tc.function.name, arguments: tc.function.arguments },
    }));
  }
  const body = {
    id: agg.id || `chatcmpl-${Date.now()}`,
    object: 'chat.completion',
    created: agg.created || Math.floor(Date.now() / 1000),
    model: agg.model || '',
    choices: [{ index: 0, message, finish_reason: agg.finish || 'stop' }],
  };
  if (agg.usage) body.usage = agg.usage;
  return body;
}

// ------------------------------------------------------- per-session account
// Conversations are identified by the request's prompt_cache_key (Kimi Code
// sends session_<id> there). state.sessions[sessionId].accounts[providerId]
// pins the billing account for that conversation only; switching the global
// account (sidebar) or another conversation never changes it.
const MAX_SESSIONS = 200;

function ensureSessionRecord(sessionId) {
  if (!sessionId) return undefined;
  if (!state.sessions || typeof state.sessions !== 'object') state.sessions = {};
  let rec = state.sessions[sessionId];
  if (!rec || typeof rec !== 'object') rec = state.sessions[sessionId] = { accounts: {}, updatedAt: Date.now() };
  if (!rec.accounts || typeof rec.accounts !== 'object') rec.accounts = {};
  return rec;
}

function pruneSessions() {
  if (!state.sessions || typeof state.sessions !== 'object') return;
  const ids = Object.keys(state.sessions);
  if (ids.length <= MAX_SESSIONS) return;
  ids.sort((a, b) => (Number(state.sessions[a] && state.sessions[a].updatedAt) || 0) - (Number(state.sessions[b] && state.sessions[b].updatedAt) || 0));
  for (const id of ids.slice(0, ids.length - MAX_SESSIONS)) delete state.sessions[id];
}

// Latest credits rows per provider: used to refuse a conversation whose bound
// account is known to be signed out, instead of failing later with a 401.
const creditsSnapshot = new Map();

function rememberCredits(providerId, rows) {
  const map = new Map();
  for (const row of rows || []) if (row && row.id) map.set(row.id, row);
  creditsSnapshot.set(providerId, map);
}

const accountsCache = new Map();

async function accountsCached(provider) {
  const hit = accountsCache.get(provider.providerId);
  if (hit && Date.now() - hit.at < 3000) return hit.rows;
  let rows = [];
  try { rows = await provider.accounts(); } catch { rows = []; }
  accountsCache.set(provider.providerId, { at: Date.now(), rows });
  return rows;
}

async function resolveRequestAccount(provider, sessionId) {
  const providerId = provider.providerId;
  const rec = sessionId ? ensureSessionRecord(sessionId) : undefined;
  const bound = rec && rec.accounts ? rec.accounts[providerId] : '';
  if (bound) {
    const accounts = await accountsCached(provider);
    const hit = accounts.find((a) => a.id === bound);
    if (!hit) {
      return { invalid: true, error: `当前会话绑定的账号（${String(bound).slice(0, 8)}）已不存在，请在输入框旁的账号选择中重新选择其它账号。` };
    }
    const row = creditsSnapshot.get(providerId) ? creditsSnapshot.get(providerId).get(bound) : undefined;
    if (row && row.authExpired === true) {
      if (provider.kind === 'opencode') {
        return { invalid: true, error: `「${hit.name || bound}」的 API Key 已过期：请在右侧「平台聚合」面板点「更新密钥」，到 OpenCode Console 新建 Key 后填入。` };
      }
      return { invalid: true, error: `当前会话绑定的账号「${hit.name || bound}」登录已失效，请在输入框旁的账号选择中改选其它账号，或重新登录该账号。` };
    }
    return { accountId: bound, accountName: hit.name || bound };
  }
  let current = '';
  try { if (typeof provider.currentAccountId === 'function') current = (await provider.currentAccountId()) || ''; } catch { current = ''; }
  return { accountId: current };
}

// Trae 上游的 4011 access_rejected [U002] 表示某个请求字段超过字节上限
// （实测顶层 user_input / query 约 128 KiB UTF-8 序列化字节）。桥会在发送前
// 把超长字段改成尾部预览（完整文本仍在 render_context.variables.user_input），
// 正常情况下不会再出现。这里不再映射为 context_length_exceeded：Kimi Code
// 收到该错误会触发自动压缩，并把模型的有效上下文上限永久降到当前 token 的 85%。
function accessRejectedError(text) {
  const m = /access_rejected\s*\[(U00\d)\]/i.exec(String(text || ''));
  if (!m) return null;
  return {
    status: 400,
    body: {
      error: {
        message: `Trae 上游拒绝了本次请求（4011 access_rejected [${m[1]}]）：请求内容超出 Trae 单字段长度上限（约 128 KiB）。请新建会话或压缩上下文后重试。`,
        type: 'invalid_request_error',
        code: 'trae_request_too_large',
      },
    },
  };
}

async function proxy(req, res, provider, targetPath, search) {
  if (!bearerOk(req)) return json(res, 401, { error: 'unauthorized' });
  let bodyText;
  let wantsStream = false;
  let requestModel = '';
  let sessionId = '';
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    bodyText = await readBody(req, 64 * 1024 * 1024);
    try {
      const parsed = JSON.parse(bodyText);
      wantsStream = parsed?.stream === true;
      if (typeof parsed?.model === 'string') requestModel = parsed.model;
      if (typeof parsed?.prompt_cache_key === 'string' && parsed.prompt_cache_key.trim() !== '') sessionId = parsed.prompt_cache_key.trim();
      // The connector shims always answer with SSE; for a non-streaming caller
      // we aggregate below, so asking the shim for a stream is harmless.
      if (parsed !== null && typeof parsed === 'object' && parsed.stream === false) {
        parsed.stream = true;
        bodyText = JSON.stringify(parsed);
      }
    } catch { /* not JSON: forward verbatim */ }
  }
  if (sessionId) {
    const isNewSession = !(state.sessions && typeof state.sessions === 'object' && state.sessions[sessionId]);
    const rec = ensureSessionRecord(sessionId);
    if (isNewSession && state.pendingAccounts && state.pendingAccounts.accounts) {
      const pend = state.pendingAccounts;
      const fresh = !pend.at || (Date.now() - pend.at) < 30 * 60 * 1000;
      const entries = Object.entries(pend.accounts).filter(([, v]) => typeof v === 'string' && v !== '');
      if (fresh && entries.length && rec) {
        for (const [pid, aid] of entries) if (!rec.accounts[pid]) rec.accounts[pid] = aid;
        log(`session ${sessionId.slice(0, 26)}: 新会话继承待选账号 ${JSON.stringify(rec.accounts)}`);
      }
      state.pendingAccounts = { accounts: {}, at: 0 };
      saveState(state);
    }
    if (rec) {
      rec.lastProviderId = provider.providerId;
      if (requestModel) rec.lastModel = requestModel;
      rec.updatedAt = Date.now();
      pruneSessions();
      scheduleStateSave();
    }
  }
  const resolved = await resolveRequestAccount(provider, sessionId);
  if (resolved.invalid) {
    log(`session ${sessionId.slice(0, 26)}: ${resolved.error}`);
    return json(res, 409, { error: { message: resolved.error, type: 'bridge_session_account', code: 'session_account_invalid' } });
  }
  const accountId = resolved.accountId || '';
  if (sessionId) {
    const rec = ensureSessionRecord(sessionId);
    if (rec) {
      rec.lastProviderId = provider.providerId;
      rec.lastAccountId = accountId;
      if (requestModel) rec.lastModel = requestModel;
      rec.updatedAt = Date.now();
      scheduleStateSave();
    }
  }
  const releaseActive = trackActiveAccount(provider.providerId, accountId);
  if (releaseActive) {
    res.once('finish', releaseActive);
    res.once('close', releaseActive);
  }
  let targetShim;
  try {
    if (typeof provider.upstreamFor === 'function') targetShim = await provider.upstreamFor(accountId, sessionId);
    else if (typeof provider.shimFor === 'function') targetShim = await provider.shimFor(accountId);
    else targetShim = { baseUrl: provider.shim.baseUrl(), token: provider.shimToken() };
  } catch (error) {
    return json(res, 502, { error: { message: `无法准备账号转发通道：${error?.message ?? error}`, type: 'bridge' } });
  }
  const target = `${targetShim.baseUrl}${targetPath}${search}`;
  const headers = {};
  for (const h of ['content-type', 'accept', 'openai-beta', 'user-agent']) {
    if (req.headers[h]) headers[h] = req.headers[h];
  }
  headers.authorization = `Bearer ${targetShim.token}`;
  if (targetShim.headers && typeof targetShim.headers === 'object') {
    for (const [k, v] of Object.entries(targetShim.headers)) if (typeof v === 'string' && v !== '') headers[k.toLowerCase()] = v;
  }
  const init = { method: req.method, headers, signal: AbortSignal.timeout(30 * 60 * 1000) };
  if (bodyText !== undefined) init.body = bodyText;
  let upstream;
  try {
    upstream = await fetch(target, init);
  } catch (error) {
    return json(res, 502, { error: { message: `bridge upstream unreachable: ${error?.message ?? error}`, type: 'bridge' } });
  }
  if (!upstream.ok && typeof provider.errorMessage === 'function') {
    const raw = await upstream.text();
    const msg = provider.errorMessage(upstream.status, raw) || '';
    if (msg) {
      log(`upstream error ${upstream.status} (${provider.providerId}/${requestModel}): ${msg}`);
      return json(res, upstream.status, { error: { message: msg, type: 'upstream', code: upstream.status === 401 ? 'auth_error' : 'upstream_error' } });
    }
    res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || 'application/json; charset=utf-8' });
    res.end(raw);
    return;
  }
  const contentType = String(upstream.headers.get('content-type') || '');
  const isSse = contentType.includes('text/event-stream');
  if (isSse && !wantsStream && upstream.ok) {
    const text = await upstream.text();
    const agg = aggregateSse(text);
    harvestQuota(provider, accountId, requestModel, agg.usage);
    if (agg.error) {
      maybeRecordFreeQuotaError(provider, accountId, requestModel, undefined, text);
      const rawError = typeof agg.error === 'string' ? agg.error : (agg.error.message || JSON.stringify(agg.error));
      const limited = accessRejectedError(rawError) || accessRejectedError(text);
      if (limited) {
        log(`trae request field too long (${provider.providerId}/${requestModel}); returning trae_request_too_large`);
        return json(res, limited.status, limited.body);
      }
      return json(res, 502, { error: { message: rawError, type: 'upstream' } });
    }
    return json(res, 200, completionFromSse(agg));
  }
  const out = {};
  for (const [k, v] of upstream.headers) {
    if (k === 'content-encoding' || k === 'transfer-encoding' || k === 'content-length' || k === 'connection') continue;
    out[k] = v;
  }
  if (!isSse) {
    const text = await upstream.text();
    if (!upstream.ok) {
      const limited = accessRejectedError(text);
      if (limited) {
        log(`trae request field too long (${provider.providerId}/${requestModel}); returning trae_request_too_large`);
        return json(res, limited.status, limited.body);
      }
    }
    let doc;
    try { doc = JSON.parse(text); } catch { doc = undefined; }
    harvestQuotaFromDoc(provider, accountId, requestModel, doc);
    if (!upstream.ok) maybeRecordFreeQuotaError(provider, accountId, requestModel, doc, text);
    res.writeHead(upstream.status, out);
    res.end(text);
    return;
  }
  res.writeHead(upstream.status, out);
  res.flushHeaders?.();
  if (upstream.body) {
    const node = Readable.fromWeb(upstream.body);
    let pending = '';
    const scan = (chunk) => {
      pending += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      let start = 0;
      let idx;
      while ((idx = pending.indexOf('\n', start)) >= 0) {
        const line = pending.slice(start, idx).trim();
        start = idx + 1;
        if (!line.startsWith('data:') || !line.includes('"quota"')) continue;
        try {
          const payload = JSON.parse(line.slice(5).trim());
          const usage = payload && (payload.usage || (payload.data && payload.data.usage));
          if (usage && usage.quota) recordFreeQuota(provider.providerId, accountId, requestModel, usage.quota);
        } catch { /* non-JSON data line */ }
      }
      if (start > 0) pending = pending.slice(start);
      if (pending.length > 1024 * 1024) pending = pending.slice(-65536);
    };
    node.on('data', scan);
    node.on('error', () => res.destroy());
    node.pipe(res);
  } else {
    res.end();
  }
}

const IMAGE_PROVIDERS = ['workbuddy-global', 'workbuddy-cn'];

function imageErrorStatus(code) {
  switch (code) {
    case 'INVALID_ARGS':
    case 'NO_ACCOUNT': return 400;
    case 'AUTH': return 401;
    case 'OUT_OF_CREDIT': return 402;
    case 'RATE_LIMIT': return 429;
    case 'NO_ROUTE': return 404;
    default: return 502;
  }
}

function imageErrorDoc(error) {
  const code = String((error && error.code) || 'UPSTREAM');
  const message = String((error && error.message) || error || 'image request failed');
  return { error: { message, type: 'image', code } };
}

function imageRequestError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function imageProviderFor(requested, requestedModel, tag) {
  const id = String(requested || '').trim();
  if (id) {
    if (!IMAGE_PROVIDERS.includes(id)) {
      throw imageRequestError('INVALID_ARGS', `不支持的图片渠道 ${id}（支持：${IMAGE_PROVIDERS.join('、')}）`);
    }
    return id;
  }
  // 只给了 model 没给 provider 时，按该模型所属渠道推断（例如 hunyuan-image-alpha → workbuddy-cn）。
  const model = String(requestedModel || '').trim();
  if (model) {
    for (const candidate of IMAGE_PROVIDERS) {
      const p = providers[candidate];
      if (!p || typeof p.mediaModels !== 'function') continue;
      try {
        const r = await p.mediaModels('');
        if (r.models.some((m) => m.id === model && (!tag || m.tags.includes(tag)))) return candidate;
      } catch { /* 尝试下一个渠道 */ }
    }
  }
  for (const candidate of IMAGE_PROVIDERS) {
    const p = providers[candidate];
    if (!p) continue;
    try {
      const list = await p.accounts();
      if (Array.isArray(list) && list.length > 0) return candidate;
    } catch { /* 尝试下一个渠道 */ }
  }
  return IMAGE_PROVIDERS[0];
}

function imageDefaultsOf() {
  const d = state.imageDefaults && typeof state.imageDefaults === 'object' ? state.imageDefaults : {};
  return {
    generate: typeof d.generate === 'string' ? d.generate : '',
    edit: typeof d.edit === 'string' ? d.edit : '',
  };
}

async function findImageModel(modelId) {
  const wanted = String(modelId || '').trim();
  if (!wanted) return null;
  for (const candidate of IMAGE_PROVIDERS) {
    const p = providers[candidate];
    if (!p || typeof p.mediaModels !== 'function') continue;
    try {
      const r = await p.mediaModels('');
      const hit = (Array.isArray(r.models) ? r.models : []).find((m) => m.id === wanted);
      if (hit) return { providerId: candidate, model: hit };
    } catch { /* 尝试下一个渠道 */ }
  }
  return null;
}

// 面板「生图」页保存的全局默认模型：请求未指定 model 时套用；失效或跨渠道时回退原逻辑。
async function resolveImageModel(requestedModel, requestedProvider, tag) {
  const explicit = String(requestedModel || '').trim();
  if (explicit) return explicit;
  const defaults = imageDefaultsOf();
  const wanted = tag === 'image-to-image' ? defaults.edit : defaults.generate;
  if (!wanted) return '';
  const found = await findImageModel(wanted);
  if (!found || !Array.isArray(found.model.tags) || !found.model.tags.includes(tag)) return '';
  if (requestedProvider && found.providerId !== requestedProvider) return '';
  return wanted;
}

async function handleImageGenerate(res, body) {
  try {
    const model = await resolveImageModel(body.model, body.provider, 'text-to-image');
    const providerId = await imageProviderFor(body.provider, model, 'text-to-image');
    const p = providers[providerId];
    if (!p || typeof p.generateImage !== 'function') throw imageRequestError('INVALID_ARGS', `渠道 ${providerId} 不支持文生图`);
    const r = await p.generateImage({ prompt: body.prompt, model: model || undefined, size: body.size, accountId: body.accountId || '' });
    return json(res, 200, { ok: true, ...r });
  } catch (error) {
    log(`image generate failed: ${error?.message ?? error}`);
    return json(res, imageErrorStatus(error?.code), imageErrorDoc(error));
  }
}

async function handleImageEdit(res, body) {
  try {
    const model = await resolveImageModel(body.model, body.provider, 'image-to-image');
    const providerId = await imageProviderFor(body.provider, model, 'image-to-image');
    const p = providers[providerId];
    if (!p || typeof p.editImage !== 'function') throw imageRequestError('INVALID_ARGS', `渠道 ${providerId} 不支持图片编辑`);
    const r = await p.editImage({ prompt: body.prompt, model: model || undefined, size: body.size, image: body.image, accountId: body.accountId || '' });
    return json(res, 200, { ok: true, ...r });
  } catch (error) {
    log(`image edit failed: ${error?.message ?? error}`);
    return json(res, imageErrorStatus(error?.code), imageErrorDoc(error));
  }
}

async function openaiImage(req, res, providerId, edit) {
  if (!bearerOk(req)) return json(res, 401, { error: { message: 'unauthorized', type: 'auth_error' } });
  if (!IMAGE_PROVIDERS.includes(providerId)) {
    return json(res, 404, { error: { message: `渠道 ${providerId} 不支持图片接口（仅 ${IMAGE_PROVIDERS.join('、')}）`, type: 'invalid_request_error' } });
  }
  let body;
  try {
    body = JSON.parse((await readBody(req, 64 * 1024 * 1024)) || '{}');
  } catch {
    return json(res, 400, { error: { message: '请求体不是合法 JSON', type: 'invalid_request_error' } });
  }
  const p = providers[providerId];
  try {
    const tag = edit ? 'image-to-image' : 'text-to-image';
    const model = await resolveImageModel(body.model, providerId, tag);
    const r = edit
      ? await p.editImage({ prompt: body.prompt, model: model || undefined, size: body.size, image: body.image, accountId: body.accountId || '' })
      : await p.generateImage({ prompt: body.prompt, model: model || undefined, size: body.size, accountId: body.accountId || '' });
    const item = {};
    if (r.url) item.url = r.url;
    if (r.b64) item.b64_json = r.b64;
    return json(res, 200, {
      created: r.created || Math.floor(Date.now() / 1000),
      data: [item],
      model: r.model,
      ...(r.credit != null ? { usage: { credit: r.credit } } : {}),
    });
  } catch (error) {
    log(`openai image ${edit ? 'edit' : 'generation'} failed: ${error?.message ?? error}`);
    return json(res, imageErrorStatus(error?.code), imageErrorDoc(error));
  }
}

async function api(req, res, pathname, url) {
  const method = req.method || 'GET';
  const body = method === 'POST' || method === 'PUT' ? JSON.parse((await readBody(req)) || '{}') : {};

  if (method === 'GET' && pathname === '/api/images/models') {
    const result = { ok: true, defaults: imageDefaultsOf(), providers: {} };
    for (const id of IMAGE_PROVIDERS) {
      const p = providers[id];
      if (!p || typeof p.mediaModels !== 'function') continue;
      try {
        const r = await p.mediaModels(url.searchParams.get('accountId') || '');
        result.providers[id] = { ok: true, accountId: r.accountId, models: r.models };
      } catch (error) {
        result.providers[id] = { ok: false, code: String(error?.code || 'UPSTREAM'), error: String(error?.message ?? error) };
      }
    }
    return json(res, 200, result);
  }
  if (method === 'POST' && pathname === '/api/images/defaults') {
    const next = imageDefaultsOf();
    for (const [key, tag] of [['generate', 'text-to-image'], ['edit', 'image-to-image']]) {
      if (!Object.prototype.hasOwnProperty.call(body, key)) continue;
      const value = String(body[key] || '').trim();
      if (!value) { next[key] = ''; continue; }
      const found = await findImageModel(value);
      if (!found) {
        return json(res, 400, imageErrorDoc(imageRequestError('INVALID_ARGS', `未知的媒体模型 ${value}`)));
      }
      if (!Array.isArray(found.model.tags) || !found.model.tags.includes(tag)) {
        return json(res, 400, imageErrorDoc(imageRequestError('INVALID_ARGS', `模型 ${value} 不支持该操作（需要 ${tag}）`)));
      }
      next[key] = value;
    }
    state.imageDefaults = next;
    saveState(state);
    log(`image defaults saved: generate=${next.generate || '-'} edit=${next.edit || '-'}`);
    return json(res, 200, { ok: true, defaults: next });
  }
  if (method === 'POST' && pathname === '/api/images/generate') return handleImageGenerate(res, body);
  if (method === 'POST' && pathname === '/api/images/edit') return handleImageEdit(res, body);

  if (method === 'GET' && pathname === '/api/status') {
    const result = { bridge: { port: PORT, pid: process.pid, stateDir: STATE_DIR }, platforms: PLATFORMS, providers: {} };
    await Promise.all(Object.entries(providers).map(async ([id, p]) => {
      let row;
      try { row = await p.status(); }
      catch (error) { row = { provider: id, error: String(error?.message ?? error) }; }
      if (row && typeof row === 'object') {
        if (!row.ui && p.ui) row.ui = typeof p.ui === 'function' ? p.ui() : p.ui;
        row.freeQuota = state.freeQuota[id] || {};
      }
      result.providers[id] = row;
    }));
    return json(res, 200, result);
  }

  if (method === 'GET' && pathname === '/api/checkin/status') {
    if (!checkinManager) return json(res, 503, { error: '签到服务未就绪' });
    return json(res, 200, checkinManager.status());
  }

  if (method === 'POST' && pathname === '/api/checkin/run') {
    if (!checkinManager) return json(res, 503, { error: '签到服务未就绪' });
    const pids = Array.isArray(body.providers)
      ? body.providers.filter((id) => typeof id === 'string' && ['workbuddy-cn', 'workbuddy-global', 'trae-cn'].includes(id))
      : undefined;
    try {
      const result = await checkinManager.run({ providers: pids, force: body.force !== false });
      return json(res, 200, result);
    } catch (error) {
      return json(res, 502, { error: String(error?.message ?? error) });
    }
  }

  if (method === 'GET' && pathname === '/api/credits') {
    const id = url.searchParams.get('provider') || '';
    const p = providers[id];
    if (!p) return json(res, 404, { error: 'unknown provider' });
    try {
      const rows = await p.credits(url.searchParams.get('force') === '1');
      rememberCredits(id, rows);
      return json(res, 200, { provider: id, at: Date.now(), accounts: rows });
    } catch (error) {
      return json(res, 502, { error: String(error?.message ?? error) });
    }
  }

  if (method === 'GET' && pathname === '/api/models') {
    const id = url.searchParams.get('provider') || '';
    const p = providers[id];
    if (!p) return json(res, 404, { error: 'unknown provider' });
    return json(res, 200, {
      provider: id,
      models: decorateModels(id, p.models()),
      disabled: disabledIdsOf(id),
      extended: state.extendedContext[id] || [],
      budgets: contextBudgetsOf(id),
    });
  }

  if (method === 'POST' && pathname === '/api/select') {
    const provider = providers[body.provider];
    if (!provider) return json(res, 404, { error: 'unknown provider' });
    const selected = await provider.select(body.accountId || undefined);
    state.selected[body.provider] = selected || '';
    saveState(state);
    return json(res, 200, { ok: true, selected: selected || null });
  }

  if (method === 'GET' && pathname === '/api/model-labels') {
    const labels = [];
    for (const p of PROVIDERS) {
      const provider = providers[p.id];
      if (!provider) continue;
      let models = [];
      try { models = provider.models(); } catch { models = []; }
      for (const m of models) labels.push({ label: displayNameOf(m, p.id), providerId: p.id, modelId: m.id });
    }
    return json(res, 200, { providers: PROVIDERS, labels });
  }

  if (method === 'GET' && pathname === '/api/session-accounts') {
    const sessions = state.sessions && typeof state.sessions === 'object' ? state.sessions : {};
    return json(res, 200, { ok: true, sessions, active: activeAccountsList() });
  }

  if (method === 'GET' && pathname === '/api/session-account') {
    const sessionId = url.searchParams.get('sessionId') || '';
    if (!sessionId) {
      // No session yet (a brand-new conversation): report the pending
      // selection that the first request of a new session will inherit.
      const pend = state.pendingAccounts && state.pendingAccounts.accounts ? state.pendingAccounts.accounts : {};
      return json(res, 200, {
        sessionId: '',
        lastProviderId: '',
        lastModel: '',
        accounts: {},
        pending: { accounts: { ...pend }, at: state.pendingAccounts && state.pendingAccounts.at ? state.pendingAccounts.at : 0 },
      });
    }
    const rec = state.sessions && typeof state.sessions === 'object' ? state.sessions[sessionId] : undefined;
    return json(res, 200, {
      sessionId,
      lastProviderId: rec && rec.lastProviderId ? rec.lastProviderId : '',
      lastModel: rec && rec.lastModel ? rec.lastModel : '',
      accounts: rec && rec.accounts ? { ...rec.accounts } : {},
    });
  }

  if (method === 'POST' && pathname === '/api/session-account') {
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    const providerId = typeof body.provider === 'string' ? body.provider : '';
    const provider = providers[providerId];
    if (!provider) return json(res, 404, { error: 'unknown provider' });
    const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : '';
    if (accountId) {
      let accounts = [];
      try { accounts = await provider.accounts(); } catch { accounts = []; }
      if (!accounts.some((a) => a.id === accountId)) return json(res, 404, { error: '账号不存在或已移除' });
    }
    if (!sessionId) {
      if (!state.pendingAccounts || typeof state.pendingAccounts !== 'object') state.pendingAccounts = { accounts: {}, at: 0 };
      if (!state.pendingAccounts.accounts || typeof state.pendingAccounts.accounts !== 'object') state.pendingAccounts.accounts = {};
      if (accountId) state.pendingAccounts.accounts[providerId] = accountId; else delete state.pendingAccounts.accounts[providerId];
      state.pendingAccounts.at = Object.keys(state.pendingAccounts.accounts).length ? Date.now() : 0;
      saveState(state);
      log(`pending new-session account -> ${providerId}: ${accountId ? accountId.slice(0, 8) : '(跟随默认)'}`);
      return json(res, 200, { ok: true, sessionId: '', pending: { accounts: { ...state.pendingAccounts.accounts }, at: state.pendingAccounts.at } });
    }
    const rec = ensureSessionRecord(sessionId);
    if (!rec) return json(res, 400, { error: '缺少 sessionId' });
    if (accountId) rec.accounts[providerId] = accountId; else delete rec.accounts[providerId];
    rec.updatedAt = Date.now();
    pruneSessions();
    saveState(state);
    log(`session ${sessionId.slice(0, 26)} -> ${providerId}: ${accountId ? accountId.slice(0, 8) : '(跟随默认)'}`);
    return json(res, 200, { ok: true, sessionId, accounts: { ...rec.accounts } });
  }

  const loginStart = /^\/api\/(workbuddy-(?:cn|global))\/login\/start$/.exec(pathname);
  if (method === 'POST' && loginStart) {
    const provider = providers[loginStart[1]];
    if (!provider) return json(res, 404, { error: 'unknown provider' });
    return json(res, 200, await provider.loginStart());
  }

  const loginPoll = /^\/api\/(workbuddy-(?:cn|global))\/login\/poll$/.exec(pathname);
  if (method === 'GET' && loginPoll) {
    const provider = providers[loginPoll[1]];
    if (!provider) return json(res, 404, { error: 'unknown provider' });
    const loginId = url.searchParams.get('loginId') || '';
    const result = await provider.loginPoll(loginId);
    if (result?.done && result.account) {
      clearAccountQuota(loginPoll[1], result.account.id);
      saveState(state);
      syncConfig();
    }
    return json(res, 200, result);
  }

  const catalogRefresh = /^\/api\/(workbuddy-(?:cn|global))\/catalog\/refresh$/.exec(pathname);
  if (method === 'POST' && catalogRefresh) {
    const provider = providers[catalogRefresh[1]];
    if (!provider) return json(res, 404, { error: 'unknown provider' });
    try { const models = await provider.refreshCatalog(); syncConfig(); return json(res, 200, { ok: true, count: models.length }); }
    catch (error) { return json(res, 502, { ok: false, error: String(error?.message ?? error) }); }
  }

  if (method === 'POST' && pathname === '/api/sync-models') {
    const wrote = syncConfig();
    return json(res, 200, { ok: true, wrote });
  }

  if (method === 'POST' && pathname === '/api/disabled-models') {
    const provider = providers[body.provider];
    if (!provider) return json(res, 404, { error: 'unknown provider' });
    const ids = Array.isArray(body.disabled) ? body.disabled.filter((x) => typeof x === 'string') : [];
    state.disabledModels[body.provider] = ids;
    saveState(state);
    syncConfig();
    return json(res, 200, { ok: true, disabled: ids });
  }

  if (method === 'POST' && pathname === '/api/extended-context') {
    const provider = providers[body.provider];
    if (!provider) return json(res, 404, { error: 'unknown provider' });
    const ids = Array.isArray(body.models) ? [...new Set(body.models.filter((x) => typeof x === 'string'))] : [];
    if (ids.length) state.extendedContext[body.provider] = ids;
    else delete state.extendedContext[body.provider];
    saveState(state);
    syncConfig();
    log(`${body.provider}: extended context models -> ${ids.length ? ids.join(', ') : '(none)'}`);
    return json(res, 200, { ok: true, models: ids });
  }

  if (method === 'POST' && pathname === '/api/context-budget') {
    const provider = providers[body.provider];
    if (!provider) return json(res, 404, { error: 'unknown provider' });
    const raw = body.budgets && typeof body.budgets === 'object' && !Array.isArray(body.budgets) ? body.budgets : {};
    const budgets = {};
    for (const [modelId, value] of Object.entries(raw)) {
      const n = Math.round(Number(value) || 0);
      if (typeof modelId === 'string' && modelId && n > 0) budgets[modelId] = n;
    }
    if (Object.keys(budgets).length) state.contextBudgets[body.provider] = budgets;
    else delete state.contextBudgets[body.provider];
    saveState(state);
    syncConfig();
    log(`${body.provider}: context budgets -> ${Object.keys(budgets).length ? JSON.stringify(budgets) : '(none)'}`);
    return json(res, 200, { ok: true, budgets });
  }

  const workbuddyRefresh = /^\/api\/(workbuddy-(?:cn|global))\/refresh$/.exec(pathname);
  if (method === 'POST' && workbuddyRefresh) {
    const provider = providers[workbuddyRefresh[1]];
    if (!provider) return json(res, 404, { error: 'unknown provider' });
    try { await provider.refreshNow(); return json(res, 200, { ok: true }); }
    catch (error) { return json(res, 502, { ok: false, error: String(error?.message ?? error) }); }
  }

  if (method === 'POST' && pathname === '/api/trae-cn/rescan') {
    try { const rows = await providers['trae-cn'].rescan(); return json(res, 200, { ok: true, accounts: rows.length }); }
    catch (error) { return json(res, 502, { ok: false, error: String(error?.message ?? error) }); }
  }

  if (method === 'POST' && pathname === '/api/trae-cn/refresh') {
    try { await providers['trae-cn'].refreshNow(); return json(res, 200, { ok: true }); }
    catch (error) { return json(res, 502, { ok: false, error: String(error?.message ?? error) }); }
  }

  if (method === 'POST' && pathname === '/api/trae-cn/discover') {
    try { const rows = await providers['trae-cn'].discoverModels(); syncConfig(); return json(res, 200, { ok: true, count: rows.length }); }
    catch (error) { return json(res, 502, { ok: false, error: String(error?.message ?? error) }); }
  }

  async function applyTraeLoginAccount(account, source) {
    if (!account || !account.id) return;
    try {
      const selected = await providers['trae-cn'].select(account.id);
      state.selected['trae-cn'] = selected || account.id;
      clearAccountQuota('trae-cn', account.id);
      saveState(state);
      syncConfig();
      log(`trae-cn: 浏览器登录成功（${source}）：${account.name || account.id}（${account.merged ? '更新已有账号' : '新增账号'}），已切换为当前账号`);
    } catch (error) {
      log(`trae-cn: 登录后切换账号失败：${error?.message ?? error}`);
    }
  }

  if (method === 'POST' && pathname === '/api/trae-cn/login/start') {
    const provider = providers['trae-cn'];
    if (!provider || typeof provider.loginStart !== 'function') return json(res, 404, { error: 'unknown provider' });
    try { return json(res, 200, await provider.loginStart({ private: body.private === true })); }
    catch (error) { return json(res, 502, { error: String(error?.message ?? error) }); }
  }

  if (method === 'GET' && pathname === '/api/trae-cn/login/poll') {
    const provider = providers['trae-cn'];
    if (!provider || typeof provider.loginPoll !== 'function') return json(res, 404, { error: 'unknown provider' });
    try {
      const result = await provider.loginPoll(url.searchParams.get('loginId') || '');
      if (result && result.done && result.account) await applyTraeLoginAccount(result.account, '回环回调');
      return json(res, 200, result);
    } catch (error) {
      return json(res, 200, { done: true, error: String(error?.message ?? error) });
    }
  }

  if (method === 'POST' && pathname === '/api/trae-cn/login/cancel') {
    const provider = providers['trae-cn'];
    if (provider && typeof provider.loginCancel === 'function') provider.loginCancel(body.loginId || '');
    return json(res, 200, { ok: true });
  }

  if (method === 'POST' && pathname === '/api/trae-cn/login/callback') {
    const provider = providers['trae-cn'];
    if (!provider || typeof provider.loginCallback !== 'function') return json(res, 404, { error: 'unknown provider' });
    try {
      const result = await provider.loginCallback(body.loginId || '', body.callbackUrl || '');
      if (result && result.ok && result.account) await applyTraeLoginAccount(result.account, '手动粘贴回调');
      return json(res, 200, result || { ok: false, error: '登录失败' });
    } catch (error) {
      return json(res, 200, { ok: false, error: String(error?.message ?? error) });
    }
  }

  const genericRescan = /^\/api\/([a-z0-9][a-z0-9-]*)\/rescan$/.exec(pathname);
  if (method === 'POST' && genericRescan) {
    const p = providers[genericRescan[1]];
    if (!p || typeof p.rescan !== 'function') return json(res, 404, { error: 'unknown provider' });
    try { const r = await p.rescan(); return json(res, 200, { ok: true, ...(r || {}) }); }
    catch (error) { return json(res, 502, { ok: false, error: String(error?.message ?? error) }); }
  }

  const setKeyRoute = /^\/api\/([a-z0-9][a-z0-9-]*)\/set-key$/.exec(pathname);
  if (method === 'POST' && setKeyRoute) {
    const p = providers[setKeyRoute[1]];
    if (!p || typeof p.setKey !== 'function') return json(res, 404, { error: 'unknown provider' });
    try { return json(res, 200, await p.setKey(body.key || '')); }
    catch (error) { return json(res, 400, { ok: false, error: String(error?.message ?? error) }); }
  }

  const genericCatalogRefresh = /^\/api\/([a-z0-9][a-z0-9-]*)\/catalog\/refresh$/.exec(pathname);
  if (method === 'POST' && genericCatalogRefresh) {
    const p = providers[genericCatalogRefresh[1]];
    if (!p || typeof p.refreshCatalog !== 'function') return json(res, 404, { error: 'unknown provider' });
    try { const models = await p.refreshCatalog(); syncConfig(); return json(res, 200, { ok: true, count: models.length }); }
    catch (error) { return json(res, 502, { ok: false, error: String(error?.message ?? error) }); }
  }

  return json(res, 404, { error: 'not found' });
}

const server = http.createServer(async (req, res) => {
  try {
    if (!isAllowedHost(hostOfRequest(req))) return json(res, 403, { error: 'forbidden host' });
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    const pathname = url.pathname;

    if (req.method === 'OPTIONS') {
      if (!applyCors(req, res)) return json(res, 403, { error: 'forbidden origin' });
      res.writeHead(204, { 'content-length': '0' });
      return res.end();
    }

    if (pathname === '/healthz') return json(res, 200, { ok: true, pid: process.pid, providers: Object.keys(providers) });

    if (pathname === '/api/panel-token' && req.method === 'GET') {
      if (!applyCors(req, res)) return json(res, 403, { error: 'forbidden origin' });
      return json(res, 200, { token: state.token, port: PORT });
    }

    const m = /^\/([a-z0-9][a-z0-9-]*)\/v1(\/.*)?$/.exec(pathname);
    if (m && providers[m[1]]) {
      const sub = m[2] || '';
      if (req.method === 'POST' && sub === '/images/generations') return openaiImage(req, res, m[1], false);
      if (req.method === 'POST' && sub === '/images/edits') return openaiImage(req, res, m[1], true);
      return proxy(req, res, providers[m[1]], `/v1${sub}`, url.search || '');
    }

    if (pathname.startsWith('/api/')) {
      if (originForbidden(req)) return json(res, 403, { error: 'forbidden origin' });
      applyCors(req, res);
      if (!bearerOk(req)) return json(res, 401, { error: 'unauthorized' });
      return await api(req, res, pathname, url);
    }

    return json(res, 404, { error: 'not found' });
  } catch (error) {
    log(`request error: ${error?.stack ?? error}`);
    if (!res.headersSent) return json(res, 500, { error: String(error?.message ?? error) });
    res.destroy();
  }
});

async function main() {
  ensureStateDir();
  startWatching();
  for (const region of ['cn', 'global']) {
    providers[`workbuddy-${region}`] = await createWorkBuddyProvider({ region, stateDir: STATE_DIR, log });
  }
  providers['trae-cn'] = await createTraeProvider({ stateDir: STATE_DIR, log });
  const opencodeCatalog = createOpencodeCatalog({ stateDir: STATE_DIR, log });
  for (const id of OPENCODE_CHANNEL_IDS) {
    providers[id] = createOpencodeProvider({ channelId: id, catalog: opencodeCatalog, log });
  }
  checkinManager = createCheckinManager({ providers, state, saveState, log });

  for (const [id, provider] of Object.entries(providers)) {
    const selected = state.selected[id];
    if (selected) {
      try {
        Promise.resolve(provider.select(selected)).catch((error) => log(`${id}: apply saved selection failed: ${error?.message ?? error}`));
      } catch (error) {
        log(`${id}: apply saved selection failed: ${error?.message ?? error}`);
      }
    }
  }

  await Promise.all(Object.entries(providers).map(async ([id, provider]) => {
    try { await provider.shim.ready; } catch (error) { log(`${id}: shim failed to start: ${error?.message ?? error}`); }
  }));

  // Establish per-account virtual-device sessions for Trae accounts that do not
  // have one yet (background; failures are logged by the provider).
  const traeProvider = providers['trae-cn'];
  if (traeProvider && typeof traeProvider.ensureSessions === 'function') {
    traeProvider.ensureSessions()
      .then((rows) => log(`trae-cn: ensureSessions ${JSON.stringify(rows.map((r) => ({ id: String(r.id || '').slice(0, 8), ok: r.ok === true, already: r.already === true })))}`))
      .catch((error) => log(`trae-cn: ensureSessions failed: ${error?.message ?? error}`));
  }

  // Warm the catalogs in the background; the fallback lists already serve.
  for (const [id, provider] of Object.entries(providers)) {
    (async () => {
      try {
        if (provider.kind === 'workbuddy') {
          const rows = await provider.accounts().catch(() => []);
          if (rows.length > 0) await provider.refreshCatalog();
        } else if (provider.kind === 'opencode') {
          await provider.refreshCatalog();
        } else {
          const rows = await provider.accounts().catch(() => []);
          if (rows.length > 0) await provider.discoverModels();
        }
        syncConfig();
      } catch (error) { log(`${id}: initial catalog refresh failed: ${error?.message ?? error}`); }
    })();
  }

  server.listen(PORT, HOST, () => {
    log(`workbuddy-links bridge listening on http://${HOST}:${PORT}`);
  });
  checkinManager.start(2500);
}

server.on('error', (error) => {
  log(`server error: ${error?.message ?? error}`);
  process.exit(1);
});

process.on('uncaughtException', (error) => {
  log(`uncaughtException: ${error?.stack ?? error}`);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  log(`unhandledRejection: ${reason?.stack ?? reason}`);
});
process.on('exit', (code) => {
  log(`bridge exiting (code ${code})`);
});

main().catch((error) => {
  log(`fatal: ${error?.stack ?? error}`);
  process.exitCode = 1;
});
