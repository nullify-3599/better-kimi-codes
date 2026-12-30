// OpenCode (Console) / OpenCode Go / AMD Token Factory channels for the bridge.
//
// Reuses the local opencode login (~/.local/share/opencode/auth.json) and its
// model catalog (`opencode models --verbose`), then forwards OpenAI-compatible
// requests straight to each channel's upstream endpoint. No opencode server
// process is needed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { atomicWriteFile, backupFile } from './config.mjs';

const execFileAsync = promisify(execFile);
const USER_AGENT = 'kimi-code-bridge/1.0';
const ALLOWED_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
const CHECK_TTL_MS = 60 * 1000;

export const OPENCODE_CHANNELS = {
  opencode: {
    id: 'opencode',
    label: 'OpenCode',
    platform: 'opencode',
    platformLabel: 'OpenCode',
    tab: 'OpenCode',
    full: 'OpenCode',
    authId: 'opencode',
    apiBase: 'https://opencode.ai/inference/openai',
    checkUrl: 'https://opencode.ai/inference/v1/models',
    quotaKind: 'none',
    quotaHint: '按量计费，余额与账单请在 OpenCode Console 查看',
  },
  'opencode-go': {
    id: 'opencode-go',
    label: 'OpenCode Go',
    platform: 'opencode',
    platformLabel: 'OpenCode',
    tab: 'Go',
    full: 'OpenCode Go',
    authId: 'opencode-go',
    apiBase: 'https://opencode.ai/inference/go/openai',
    checkUrl: 'https://opencode.ai/inference/go/v1/usage',
    quotaKind: 'meters',
    quotaHint: '',
  },
  amd: {
    id: 'amd',
    label: 'AMD Token Factory',
    platform: 'amd',
    platformLabel: 'AMD Token Factory',
    tab: 'AMD',
    full: 'AMD Token Factory',
    authId: 'amd',
    apiBase: 'https://developer.amd.com.cn/radeon/api',
    checkUrl: 'https://developer.amd.com.cn/radeon/api/v1/models',
    quotaKind: 'none',
    quotaHint: '免费模型，无额度限制',
  },
};

export const OPENCODE_CHANNEL_IDS = Object.keys(OPENCODE_CHANNELS);

export function isOpencodeChannel(id) {
  return Object.prototype.hasOwnProperty.call(OPENCODE_CHANNELS, id);
}

function opencodeDataDir() {
  if (process.env.OPENCODE_DATA_DIR) return process.env.OPENCODE_DATA_DIR;
  const xdg = process.env.XDG_DATA_HOME;
  if (xdg) {
    const dir = path.join(xdg, 'opencode');
    if (fs.existsSync(path.join(dir, 'auth.json'))) return dir;
  }
  return path.join(os.homedir(), '.local', 'share', 'opencode');
}

function authFile() {
  return path.join(opencodeDataDir(), 'auth.json');
}

function readAuthDoc() {
  try {
    const doc = JSON.parse(fs.readFileSync(authFile(), 'utf8'));
    return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
  } catch {
    return {};
  }
}

function authKeyOf(channel) {
  const entry = readAuthDoc()[channel.authId];
  if (!entry || typeof entry !== 'object') return '';
  return typeof entry.key === 'string' ? entry.key.trim() : '';
}

// ------------------------------------------------------------- model catalog
function binCandidates() {
  const out = [];
  if (process.env.OPENCODE_BIN) out.push({ file: process.env.OPENCODE_BIN });
  const npmDir = process.env.APPDATA ? path.join(process.env.APPDATA, 'npm') : '';
  if (npmDir) {
    out.push({ file: path.join(npmDir, 'node_modules', 'opencode-ai', 'bin', process.platform === 'win32' ? 'opencode.exe' : 'opencode') });
    if (process.platform !== 'win32') out.push({ file: path.join(npmDir, 'opencode') });
  }
  out.push({ file: 'opencode', shell: process.platform === 'win32' });
  return out;
}

function parseModelsVerbose(text) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) { i++; continue; }
    if (!line.startsWith('{')) { i++; continue; }
    let buf = '';
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (; i < lines.length; i++) {
      const l = lines[i];
      buf += l + '\n';
      for (const ch of l) {
        if (inStr) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === '"') inStr = false;
        } else if (ch === '"') inStr = true;
        else if (ch === '{') depth++;
        else if (ch === '}') depth--;
      }
      if (depth <= 0) { i++; break; }
    }
    try {
      const raw = JSON.parse(buf);
      if (raw && typeof raw === 'object' && typeof raw.id === 'string' && typeof raw.providerID === 'string') out.push(raw);
    } catch { /* skip malformed block */ }
  }
  return out;
}

function compactModel(raw) {
  const cost = raw.cost && typeof raw.cost === 'object' ? raw.cost : {};
  const limit = raw.limit && typeof raw.limit === 'object' ? raw.limit : {};
  const caps = raw.capabilities && typeof raw.capabilities === 'object' ? raw.capabilities : {};
  const input = caps.input && typeof caps.input === 'object' ? caps.input : {};
  return {
    id: raw.id,
    providerID: raw.providerID,
    name: typeof raw.name === 'string' && raw.name ? raw.name : raw.id,
    context: Number(limit.context) || 0,
    output: Number(limit.output) || 0,
    costInput: Number(cost.input) || 0,
    costOutput: Number(cost.output) || 0,
    reasoning: caps.reasoning === true,
    image: input.image === true,
    toolcall: caps.toolcall !== false,
    variants: raw.variants && typeof raw.variants === 'object' ? Object.keys(raw.variants) : [],
    status: typeof raw.status === 'string' ? raw.status : '',
  };
}

async function runOpencodeModels() {
  let lastError = null;
  for (const cand of binCandidates()) {
    if (!cand.shell && cand.file !== 'opencode' && !fs.existsSync(cand.file)) continue;
    try {
      const { stdout } = await execFileAsync(cand.file, ['models', '--verbose'], {
        timeout: 30000,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
        shell: cand.shell === true,
      });
      const rows = parseModelsVerbose(stdout);
      if (rows.length) return rows;
      lastError = new Error('opencode models 输出为空');
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('找不到 opencode 可执行文件');
}

export function createOpencodeCatalog({ stateDir, log }) {
  const file = path.join(stateDir, 'opencode-catalog.json');
  let doc = { at: 0, byProvider: {}, error: '' };
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved && typeof saved === 'object' && saved.byProvider && typeof saved.byProvider === 'object') {
      doc.at = Number(saved.at) || 0;
      doc.byProvider = saved.byProvider;
    }
  } catch { /* first run */ }
  let pending = null;

  async function refresh(force) {
    if (!force && doc.at && Date.now() - doc.at < CATALOG_TTL_MS && OPENCODE_CHANNEL_IDS.some((id) => (doc.byProvider[id] || []).length)) return;
    if (pending) return pending;
    pending = (async () => {
      try {
        const rows = await runOpencodeModels();
        const byProvider = {};
        for (const id of OPENCODE_CHANNEL_IDS) byProvider[id] = [];
        for (const raw of rows) {
          const pid = raw.providerID;
          if (!Object.prototype.hasOwnProperty.call(byProvider, pid)) continue;
          byProvider[pid].push(compactModel(raw));
        }
        doc = { at: Date.now(), byProvider, error: '' };
        try { atomicWriteFile(file, JSON.stringify(doc), { mode: 0o600 }); } catch (error) { log(`opencode catalog save failed: ${error?.message ?? error}`); }
        log(`opencode catalog refreshed: ${OPENCODE_CHANNEL_IDS.map((id) => `${id}=${byProvider[id].length}`).join(' ')}`);
      } catch (error) {
        doc.error = String(error?.message ?? error);
        log(`opencode catalog refresh failed: ${doc.error}`);
      } finally {
        pending = null;
      }
    })();
    return pending;
  }

  return {
    refresh,
    modelsFor(id) { return Array.isArray(doc.byProvider[id]) ? doc.byProvider[id] : []; },
    updatedAt() { return doc.at || 0; },
    errorOf() { return doc.error || ''; },
    isEmpty() { return !doc.at; },
  };
}

function mapCatalogModel(raw) {
  const free = Number(raw.costInput) === 0 && Number(raw.costOutput) === 0;
  const variants = Array.isArray(raw.variants) ? raw.variants : [];
  const efforts = ALLOWED_EFFORTS.filter((e) => variants.includes(e));
  const offEffort = variants.includes('none') ? 'none' : undefined;
  let reasoning;
  if (raw.reasoning === true && efforts.length > 0) {
    const defaultEffort = efforts.includes('medium') ? 'medium' : efforts[Math.floor(efforts.length / 2)];
    reasoning = { supportedEfforts: efforts, defaultEffort, ...(offEffort ? { offEffort } : {}) };
  }
  return {
    id: raw.id,
    name: raw.name || raw.id,
    contextWindow: Number(raw.context) || 0,
    maxTokens: Number(raw.output) || 0,
    supportsImages: raw.image === true,
    ...(reasoning ? { reasoning } : {}),
    ...(free ? { creditMultiplier: 0 } : {}),
  };
}

// ------------------------------------------------------------------ provider
const METER_LABELS = { rolling: '5 小时', weekly: '本周', monthly: '本月' };

function parseMeters(doc) {
  const usage = doc && typeof doc.usage === 'object' && doc.usage ? doc.usage : null;
  if (!usage) return [];
  const out = [];
  for (const id of ['rolling', 'weekly', 'monthly']) {
    const m = usage[id];
    if (!m || typeof m !== 'object') continue;
    out.push({
      id,
      label: METER_LABELS[id],
      percent: Math.max(0, Math.min(100, Math.round(Number(m.percent) || 0))),
      status: m.status === 'rate-limited' ? 'rate-limited' : 'ok',
      resetsAt: typeof m.resetsAt === 'string' ? m.resetsAt : '',
    });
  }
  return out;
}

export function createOpencodeProvider({ channelId, catalog, log }) {
  const channel = OPENCODE_CHANNELS[channelId];
  if (!channel) throw new Error(`unknown opencode channel: ${channelId}`);
  const providerId = channel.id;
  let keyCheck = { at: 0, state: 'missing', error: '', meters: [] };

  function setCheck(next) {
    keyCheck = { at: Date.now(), state: next.state || 'error', error: next.error || '', meters: Array.isArray(next.meters) ? next.meters : [] };
    return keyCheck;
  }

  function uiDescriptor() {
    return {
      platform: channel.platform,
      platformLabel: channel.platformLabel,
      tab: channel.tab,
      full: channel.full,
      loginKind: 'opencode',
      singleAccount: true,
      checkin: false,
      quotaKind: channel.quotaKind,
      quotaHint: channel.quotaHint || '',
      actions: ['rescan', 'update-key', 'refresh-catalog', 'sync-models'],
      modelTitle: '模型',
      modelUi: {},
    };
  }

  async function checkKey(force) {
    if (!force && keyCheck.at && Date.now() - keyCheck.at < CHECK_TTL_MS) return keyCheck;
    const key = authKeyOf(channel);
    if (!key) return setCheck({ state: 'missing' });
    let res;
    let text;
    try {
      res = await fetch(channel.checkUrl, {
        headers: { Authorization: `Bearer ${key}`, 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      text = await res.text();
    } catch (error) {
      return setCheck({ state: 'error', error: `无法连接 ${new URL(channel.checkUrl).host}：${String(error?.message ?? error)}` });
    }
    let doc;
    try { doc = JSON.parse(text); } catch { doc = null; }
    const code = doc && doc.error && typeof doc.error.code === 'string' ? doc.error.code : '';
    const message = doc && doc.error && typeof doc.error.message === 'string' ? doc.error.message : '';
    if (res.ok) {
      return setCheck({ state: 'ok', meters: channel.quotaKind === 'meters' ? parseMeters(doc) : [] });
    }
    if (res.status === 401 || code === 'api_key_expired') {
      return setCheck({ state: 'expired', error: message || `HTTP ${res.status}` });
    }
    if (res.status === 403) {
      return setCheck({ state: 'error', error: message || 'HTTP 403（无权限、未订阅或被上游拦截）' });
    }
    return setCheck({ state: 'error', error: message || `HTTP ${res.status}` });
  }

  function models() {
    return catalog.modelsFor(providerId).filter((m) => m && m.toolcall !== false).map(mapCatalogModel);
  }

  function defaultDisabledModels() {
    return models().filter((m) => m.creditMultiplier !== 0).map((m) => m.id);
  }

  async function accounts() {
    const key = authKeyOf(channel);
    if (!key) return [];
    const check = await checkKey(false);
    return [{
      id: 'default',
      name: channel.full,
      selected: true,
      source: 'opencode',
      keyState: check.state,
      ...(check.error ? { keyError: check.error } : {}),
    }];
  }

  async function select() {
    return authKeyOf(channel) ? 'default' : '';
  }

  async function currentAccountId() {
    return authKeyOf(channel) ? 'default' : '';
  }

  async function refreshCatalog() {
    await catalog.refresh(true);
    return models();
  }

  async function rescan() {
    keyCheck = { at: 0, state: 'missing', error: '', meters: [] };
    const list = await accounts();
    return { accounts: list.length, keyState: keyCheck.state };
  }

  async function setKey(rawKey) {
    const key = String(rawKey || '').trim();
    if (key.length < 10) throw new Error('API Key 长度不正确');
    if (/\s/.test(key)) throw new Error('API Key 不能包含空白字符');
    const file = authFile();
    let doc = {};
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) doc = parsed;
    } catch { doc = {}; }
    backupFile(file, 'opencode-auth');
    const prev = doc[channel.authId] && typeof doc[channel.authId] === 'object' ? doc[channel.authId] : {};
    doc[channel.authId] = { ...prev, type: 'api', key };
    atomicWriteFile(file, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
    keyCheck = { at: 0, state: 'missing', error: '', meters: [] };
    const check = await checkKey(true);
    log(`opencode: ${providerId} API Key updated (state=${check.state})`);
    return { ok: check.state === 'ok', keyState: check.state, error: check.error || '' };
  }

  async function upstreamFor(_accountId, sessionId) {
    const key = authKeyOf(channel);
    if (!key) throw new Error(`${channel.full} 未登录：请先在 opencode 中登录，或在「平台聚合」面板更新 API Key`);
    const headers = { 'user-agent': USER_AGENT };
    if (sessionId) headers['x-opencode-session'] = sessionId;
    return { baseUrl: channel.apiBase, token: key, headers };
  }

  function errorMessage(status, text) {
    let doc = null;
    try { doc = JSON.parse(text); } catch { doc = null; }
    const err = doc && doc.error && typeof doc.error === 'object' ? doc.error : {};
    const code = typeof err.code === 'string' ? err.code : '';
    const type = typeof err.type === 'string' ? err.type : '';
    const msg = typeof err.message === 'string' ? err.message : '';
    if (code === 'api_key_expired' || /api_key_expired/i.test(String(text || ''))) {
      return `${channel.full} 的 API Key 已过期：请到 OpenCode Console 的 API keys 页面新建 Key，然后在右侧「平台聚合」面板点「更新密钥」填入。`;
    }
    if (status === 401 || type === 'authentication_error') {
      return `${channel.full} 鉴权失败（HTTP ${status}）${msg ? '：' + msg : ''}。请在右侧「平台聚合」面板更新密钥。`;
    }
    if (status === 403 && !msg) {
      return `${channel.full} 拒绝了本次请求（HTTP 403），可能被上游风控拦截或当前账号无权限。`;
    }
    return msg;
  }

  async function credits(force) {
    const key = authKeyOf(channel);
    if (!key) return [];
    const check = await checkKey(force === true);
    const base = { id: 'default', name: channel.full, selected: true };
    const quotaHint = channel.quotaHint || '';
    if (check.state === 'expired') {
      return [{ ...base, error: check.error || 'API Key 已过期', authExpired: true, quota: { kind: channel.quotaKind, hint: quotaHint } }];
    }
    if (check.state === 'error') {
      return [{ ...base, error: check.error || '校验失败', quota: { kind: channel.quotaKind, hint: quotaHint } }];
    }
    if (channel.quotaKind === 'meters') {
      return [{ ...base, quota: { kind: 'meters', meters: check.meters || [] } }];
    }
    return [{ ...base, quota: { kind: 'none', hint: quotaHint } }];
  }

  async function status() {
    const list = await accounts().catch(() => []);
    return {
      provider: providerId,
      kind: 'opencode',
      accounts: list,
      catalog: { models: models().length, updatedAtMs: catalog.updatedAt(), error: catalog.errorOf() },
      ui: uiDescriptor(),
    };
  }

  return {
    providerId,
    kind: 'opencode',
    ui: uiDescriptor(),
    accounts,
    select,
    currentAccountId,
    models,
    defaultDisabledModels,
    refreshCatalog,
    rescan,
    setKey,
    upstreamFor,
    errorMessage,
    status,
    credits,
  };
}
