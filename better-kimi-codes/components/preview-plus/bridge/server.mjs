// Local loopback service for preview-plus.
// The plugin only resolves file paths (relative -> absolute, line suffix,
// recent projects fallback). Rendering is done by Kimi Code's built-in preview.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureStateDir, loadState, saveState, log, PORT, HOST, STATE_DIR } from './config.mjs';
import { resolveRequest, lastHookCwd } from './resolve.mjs';
import { convertOffice, pruneCache, hasLocalOffice, hasSoffice } from './office.mjs';

const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REVEAL_PS = path.join(BRIDGE_DIR, 'reveal.ps1');
const ASSOC_PS = path.join(BRIDGE_DIR, 'assoc.ps1');

const state = loadState();

const BLOCKED_EXTERNAL_EXT = new Set([
  '.exe', '.bat', '.cmd', '.com', '.scr', '.pif', '.msi', '.msp', '.lnk', '.reg',
  '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.hta', '.cpl', '.dll', '.ps1',
  '.psm1', '.jar', '.py', '.pyw', '.sh',
]);

// "Open with" is an explicit, user-chosen action (right click -> pick a program),
// so text/script source files may be opened in an editor; only true executables
// and system-level file types stay blocked.
const BLOCKED_OPEN_WITH_EXT = new Set([
  '.exe', '.bat', '.cmd', '.com', '.scr', '.pif', '.msi', '.msp', '.lnk', '.reg',
  '.vbs', '.vbe', '.jse', '.wsf', '.wsh', '.hta', '.cpl', '.dll',
]);

const BLOCKED_HANDLER_EXE = new Set([
  'wscript.exe', 'cscript.exe', 'mshta.exe', 'cmd.exe', 'powershell.exe', 'pwsh.exe',
  'rundll32.exe', 'regsvr32.exe', 'regedit.exe', 'explorer.exe',
]);

const watchArg = process.argv.indexOf('--watch-pid');
const watchPid = watchArg >= 0 ? Number(process.argv[watchArg + 1]) : 0;
function startWatching() {
  if (!Number.isInteger(watchPid) || watchPid <= 0 || watchPid === process.pid) return;
  const check = () => {
    try { process.kill(watchPid, 0); }
    catch (error) {
      if (error && error.code === 'EPERM') return;
      log(`watched process ${watchPid} exited; shutting down preview bridge`);
      process.exit(0);
    }
  };
  const timer = setInterval(check, 3000);
  timer.unref?.();
  check();
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(text);
}

function readBody(req, limit = 512 * 1024) {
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
  if (raw === 'app://renderer' || raw === 'app://kimi-code') return raw;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return '';
    return url.origin;
  } catch { return ''; }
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
  return origin;
}

function isAllowedHost(hostHeader) {
  const host = String(hostHeader || '').trim().toLowerCase();
  return host === `${HOST}:${PORT}` || host === `localhost:${PORT}` || host === `[::1]:${PORT}`;
}

function bearerOk(req) {
  const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
  return m !== null && m[1].trim() === state.token;
}

const EXT_GROUPS = [
  {
    id: 'docs',
    label: '文档办公',
    exts: ['docx', 'doc', 'docm', 'rtf', 'odt', 'xlsx', 'xls', 'xlsm', 'xlsb', 'ods', 'csv', 'tsv', 'pptx', 'ppt', 'pptm', 'ppsx', 'pps', 'odp', 'pdf', 'txt', 'md', 'markdown', 'log', 'rst', 'adoc', 'epub', 'mobi', 'azw3'],
  },
  {
    id: 'images',
    label: '图片设计',
    exts: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'tif', 'tiff', 'avif', 'heic', 'svg', 'psd', 'ai', 'sketch', 'fig', 'xcf'],
  },
  {
    id: 'media',
    label: '音视频',
    exts: ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'wma', 'mp4', 'mov', 'avi', 'mkv', 'webm', 'wmv', 'flv', 'm4v'],
  },
  {
    id: 'code-web', label: '前端代码', defaultOff: true,
    exts: ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'vue', 'svelte', 'html', 'htm', 'css', 'scss', 'less'],
  },
  {
    id: 'code-py', label: 'Python', defaultOff: true,
    exts: ['py', 'pyw', 'ipynb'],
  },
  {
    id: 'code-shell', label: '脚本与 Shell', defaultOff: true,
    exts: ['ps1', 'psm1', 'bat', 'cmd', 'sh', 'bash', 'zsh', 'sql'],
  },
  {
    id: 'code-backend', label: '后端语言', defaultOff: true,
    exts: ['java', 'kt', 'kts', 'go', 'rs', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'rb', 'php', 'swift', 'lua', 'r', 'dart', 'scala', 'pl'],
  },
  {
    id: 'config', label: '配置与数据', defaultOff: true,
    exts: ['json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env', 'xml', 'properties', 'graphql', 'proto'],
  },
  {
    id: 'build', label: '构建与工程', defaultOff: true,
    exts: ['gradle', 'cmake', 'dockerfile', 'makefile', 'editorconfig', 'gitignore'],
  },
  {
    id: 'archive', label: '压缩文件', defaultOff: true,
    exts: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'tgz', 'iso'],
  },
  {
    id: 'binary', label: '可执行与库', defaultOff: true,
    exts: ['exe', 'msi', 'dll', 'so', 'dylib', 'bin', 'class', 'jar', 'apk', 'dmg'],
  },
  {
    id: 'dataset', label: '数据文件', defaultOff: true,
    exts: ['db', 'sqlite', 'sqlite3', 'mdb', 'parquet', 'avro', 'npy', 'npz', 'pkl', 'h5', 'safetensors'],
  },
  {
    id: 'font', label: '字体文件', defaultOff: true,
    exts: ['ttf', 'otf', 'woff', 'woff2', 'eot'],
  },
  {
    id: 'cad3d', label: '3D 与 CAD', defaultOff: true,
    exts: ['obj', 'fbx', 'stl', 'gltf', 'glb', 'blend', 'dwg', 'dxf', 'step', 'stp'],
  },
];
const ALL_EXTS = EXT_GROUPS.flatMap((g) => g.exts);
const GROUP_BY_EXT = {};
for (const g of EXT_GROUPS) for (const ext of g.exts) GROUP_BY_EXT[ext] = g;

function extensionOverrides() {
  if (!state.extensionOverrides || typeof state.extensionOverrides !== 'object' || Array.isArray(state.extensionOverrides)) {
    state.extensionOverrides = {};
    if (Array.isArray(state.disabledExtensions)) {
      for (const raw of state.disabledExtensions) {
        const ext = String(raw).toLowerCase().replace(/^\./, '');
        if (ALL_EXTS.includes(ext)) state.extensionOverrides[ext] = false;
      }
    }
  }
  return state.extensionOverrides;
}

function extEnabled(ext) {
  const overrides = extensionOverrides();
  if (typeof overrides[ext] === 'boolean') return overrides[ext];
  const g = GROUP_BY_EXT[ext];
  return g ? !g.defaultOff : false;
}

function settingsPayload() {
  const groups = EXT_GROUPS.map((g) => ({
    id: g.id,
    label: g.label,
    defaultOff: !!g.defaultOff,
    items: g.exts.map((ext) => ({ ext, enabled: extEnabled(ext) })),
  }));
  const disabled = [];
  for (const g of groups) for (const it of g.items) if (!it.enabled) disabled.push(it.ext);
  return {
    ok: true,
    engines: {
      office: hasLocalOffice(),
      libreoffice: hasSoffice(),
    },
    extensions: {
      groups,
      overrides: { ...extensionOverrides() },
      disabled,
    },
  };
}

function openWithDefaultApp(filePath) {
  const platform = process.platform;
  const cmd = platform === 'win32' ? 'powershell.exe' : (platform === 'darwin' ? 'open' : 'xdg-open');
  const args = platform === 'win32'
    ? ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -FilePath $env:PVPP_OPEN_PATH']
    : [filePath];
  const env = platform === 'win32' ? { ...process.env, PVPP_OPEN_PATH: filePath } : process.env;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env });
    } catch (error) {
      resolve({ ok: false, error: String((error && error.message) || error) });
      return;
    }
    let stderr = '';
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => done({ ok: true }), 10000);
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.once('error', (error) => done({ ok: false, error: String((error && error.message) || error) }));
    child.once('close', (code) => {
      if (code === 0) done({ ok: true });
      else done({ ok: false, error: stderr.trim().slice(0, 300) || ('exit code ' + code) });
    });
  });
}

async function handleOpenExternal(body) {
  const raw = typeof body.path === 'string' ? body.path.trim() : '';
  if (!raw) return { status: 400, body: { ok: false, code: 'badPath', error: '缺少文件路径' } };
  const resolved = path.resolve(raw);
  if (!path.isAbsolute(raw)) return { status: 400, body: { ok: false, code: 'badPath', error: '需要绝对路径' } };
  let stat;
  try { stat = fs.statSync(resolved); } catch { return { status: 404, body: { ok: false, code: 'notFound', error: '文件不存在：' + resolved } }; }
  if (!stat.isFile()) return { status: 400, body: { ok: false, code: 'notFile', error: '路径不是文件' } };
  const ext = path.extname(resolved).toLowerCase();
  if (BLOCKED_EXTERNAL_EXT.has(ext)) {
    return { status: 400, body: { ok: false, code: 'blockedType', error: '出于安全考虑，不支持用系统程序直接打开该类型文件：' + ext } };
  }
  const result = await openWithDefaultApp(resolved);
  if (!result.ok) return { status: 500, body: { ok: false, code: 'openFailed', error: '打开失败：' + result.error } };
  log(`opened with default app: ${resolved}`);
  return { status: 200, body: { ok: true, path: resolved } };
}

function revealInFileManager(filePath) {
  const platform = process.platform;
  if (platform === 'win32') {
    const shell = process.env.PREVIEW_PLUS_POWERSHELL || 'powershell.exe';
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(shell, [
          '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          '-File', REVEAL_PS, '-Path', filePath,
        ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      } catch (error) {
        resolve({ ok: false, error: String((error && error.message) || error) });
        return;
      }
      let stderr = '';
      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => done({ ok: true }), 8000);
      child.stderr.on('data', (d) => { stderr += d.toString(); });
      child.once('error', (error) => done({ ok: false, error: String((error && error.message) || error) }));
      child.once('close', (code) => {
        if (code === 0) done({ ok: true });
        else done({ ok: false, error: stderr.trim().slice(0, 300) || ('exit code ' + code) });
      });
    });
  }
  const cmd = platform === 'darwin' ? 'open' : 'xdg-open';
  const args = platform === 'darwin' ? ['-R', filePath] : [path.dirname(filePath)];
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: 'ignore' });
    } catch (error) {
      resolve({ ok: false, error: String((error && error.message) || error) });
      return;
    }
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    child.once('error', (error) => done({ ok: false, error: String((error && error.message) || error) }));
    child.once('spawn', () => {
      try { child.unref(); } catch { /* ignore */ }
      done({ ok: true });
    });
  });
}

async function handleReveal(body) {
  const raw = typeof body.path === 'string' ? body.path.trim() : '';
  if (!raw) return { status: 400, body: { ok: false, code: 'badPath', error: '缺少文件路径' } };
  if (!path.isAbsolute(raw)) return { status: 400, body: { ok: false, code: 'badPath', error: '需要绝对路径' } };
  const resolved = path.resolve(raw);
  try { fs.statSync(resolved); } catch { return { status: 404, body: { ok: false, code: 'notFound', error: '文件不存在：' + resolved } }; }
  const result = await revealInFileManager(resolved);
  if (!result.ok) return { status: 500, body: { ok: false, code: 'revealFailed', error: '无法显示文件位置：' + result.error } };
  log(`revealed in file manager: ${resolved}`);
  return { status: 200, body: { ok: true, path: resolved } };
}

// ------------------------------------------------------ Windows "open with" associations
const assocCache = new Map();
const ASSOC_TTL = 60 * 1000;

function runAssocScript(filePath, extraArgs) {
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: true, platform: process.platform, ext: '', handlers: [] });
  }
  return new Promise((resolve) => {
    const args = [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', ASSOC_PS, '-Path', filePath,
      ...(extraArgs || []),
    ];
    let child;
    try {
      child = spawn('powershell.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ ok: false, error: String((error && error.message) || error) });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      done({ ok: false, error: '查询打开方式超时' });
    }, 10000);
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.once('error', (error) => done({ ok: false, error: String((error && error.message) || error) }));
    child.once('close', (code) => {
      if (code !== 0) {
        done({ ok: false, error: stderr.trim().slice(0, 300) || ('exit code ' + code) });
        return;
      }
      try {
        done(JSON.parse(stdout.trim()));
      } catch {
        done({ ok: false, error: '无法解析打开方式列表' });
      }
    });
  });
}

function normalizeAssocPayload(payload, ext) {
  const rawList = payload && payload.handlers
    ? (Array.isArray(payload.handlers) ? payload.handlers : [payload.handlers])
    : [];
  const handlers = [];
  const seen = new Set();
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const command = String(item.command || '').trim();
    if (!command) continue;
    const exeBase = command.split(/[\\/]/).pop().toLowerCase();
    if (BLOCKED_HANDLER_EXE.has(exeBase)) continue;
    const key = command.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const id = crypto.createHash('sha1').update(command).digest('hex').slice(0, 12);
    handlers.push({
      id,
      name: String(item.name || path.basename(command)).slice(0, 80),
      command,
      isDefault: !!item.isDefault,
      recommended: !!item.recommended,
    });
  }
  handlers.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  return {
    ok: true,
    platform: process.platform,
    ext,
    handlers: handlers.slice(0, 12),
  };
}

async function getAssociations(filePath, force) {
  const ext = path.extname(filePath).toLowerCase();
  if (!ext) return { ok: true, platform: process.platform, ext: '', handlers: [] };
  const cached = assocCache.get(ext);
  if (!force && cached && Date.now() - cached.at < ASSOC_TTL) return cached.payload;
  const raw = await runAssocScript(filePath);
  if (!raw || raw.ok === false) {
    return { ok: false, platform: process.platform, ext, handlers: [], error: (raw && raw.error) || '查询打开方式失败' };
  }
  const payload = normalizeAssocPayload(raw, ext);
  assocCache.set(ext, { at: Date.now(), payload });
  return payload;
}

async function handleAssociations(body) {
  const raw = typeof body.path === 'string' ? body.path.trim() : '';
  if (!raw) return { status: 400, body: { ok: false, code: 'badPath', error: '缺少文件路径' } };
  if (!path.isAbsolute(raw)) return { status: 400, body: { ok: false, code: 'badPath', error: '需要绝对路径' } };
  const resolved = path.resolve(raw);
  let stat;
  try { stat = fs.statSync(resolved); } catch { return { status: 404, body: { ok: false, code: 'notFound', error: '文件不存在：' + resolved } }; }
  if (!stat.isFile()) return { status: 400, body: { ok: false, code: 'notFile', error: '路径不是文件' } };
  const payload = await getAssociations(resolved, false);
  if (!payload.ok) return { status: 500, body: payload };
  return { status: 200, body: payload };
}

function openSystemOpenWithDialog(filePath) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', filePath], {
        windowsHide: true,
        stdio: 'ignore',
        detached: true,
      });
    } catch (error) {
      resolve({ ok: false, error: String((error && error.message) || error) });
      return;
    }
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    child.once('error', (error) => done({ ok: false, error: String((error && error.message) || error) }));
    child.once('spawn', () => {
      try { child.unref(); } catch { /* ignore */ }
      done({ ok: true });
    });
  });
}

async function handleOpenWith(body) {
  const raw = typeof body.path === 'string' ? body.path.trim() : '';
  if (!raw) return { status: 400, body: { ok: false, code: 'badPath', error: '缺少文件路径' } };
  if (!path.isAbsolute(raw)) return { status: 400, body: { ok: false, code: 'badPath', error: '需要绝对路径' } };
  const resolved = path.resolve(raw);
  let stat;
  try { stat = fs.statSync(resolved); } catch { return { status: 404, body: { ok: false, code: 'notFound', error: '文件不存在：' + resolved } }; }
  if (!stat.isFile()) return { status: 400, body: { ok: false, code: 'notFile', error: '路径不是文件' } };
  const ext = path.extname(resolved).toLowerCase();
  if (BLOCKED_OPEN_WITH_EXT.has(ext)) {
    return { status: 400, body: { ok: false, code: 'blockedType', error: '出于安全考虑，不支持用系统程序直接打开该类型文件：' + ext } };
  }
  if (process.platform !== 'win32') {
    return { status: 400, body: { ok: false, code: 'unsupported', error: '打开方式列表仅支持 Windows' } };
  }
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!id) return { status: 400, body: { ok: false, code: 'badHandler', error: '缺少打开方式' } };

  if (id === 'system-dialog') {
    const result = await openSystemOpenWithDialog(resolved);
    if (!result.ok) return { status: 500, body: { ok: false, code: 'openFailed', error: '无法打开系统“打开方式”对话框：' + result.error } };
    log(`opened system open-with dialog: ${resolved}`);
    return { status: 200, body: { ok: true, systemDialog: true } };
  }

  const payload = await getAssociations(resolved, false);
  const handler = payload.ok && Array.isArray(payload.handlers)
    ? payload.handlers.find((h) => h.id === id)
    : null;
  if (!handler) {
    return { status: 404, body: { ok: false, code: 'handlerNotFound', error: '未找到该打开方式，请重新右键刷新列表' } };
  }
  const result = await runAssocScript(resolved, ['-Open', '1', '-Handler', handler.command]);
  if (!result || result.ok === false) {
    return { status: 500, body: { ok: false, code: 'openFailed', error: (result && result.error) || '打开失败' } };
  }
  log(`opened with handler ${handler.name}: ${resolved}`);
  return { status: 200, body: { ok: true, path: resolved, handler: handler.name } };
}

async function handleApi(req, res, pathname) {
  const method = req.method || 'GET';
  if (method === 'POST' && pathname === '/api/client-log') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const safe = {
      stage: String(body.stage || '').slice(0, 80),
      detail: String(body.detail || '').slice(0, 600),
      roots: Number(body.roots) || 0,
      keys: Array.isArray(body.keys) ? body.keys.slice(0, 8).map((k) => Array.isArray(k) ? k.slice(0, 80) : []) : [],
    };
    log(`client diag ${JSON.stringify(safe)}`);
    return sendJson(res, 200, { ok: true });
  }
  if (method === 'GET' && pathname === '/api/settings') {
    return sendJson(res, 200, settingsPayload());
  }
  if (method === 'POST' && pathname === '/api/settings/extensions') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const valid = new Set(ALL_EXTS);
    const clean = {};
    if (body.overrides && typeof body.overrides === 'object' && !Array.isArray(body.overrides)) {
      for (const [k, v] of Object.entries(body.overrides)) {
        const ext = String(k).toLowerCase().replace(/^\./, '');
        if (valid.has(ext) && typeof v === 'boolean') clean[ext] = v;
      }
    } else if (Array.isArray(body.disabled)) {
      const off = new Set(body.disabled.map((x) => String(x).toLowerCase().replace(/^\./, '')).filter((x) => valid.has(x)));
      for (const g of EXT_GROUPS) {
        if (g.defaultOff) continue;
        for (const ext of g.exts) clean[ext] = !off.has(ext);
      }
    }
    state.extensionOverrides = clean;
    delete state.disabledExtensions;
    saveState(state);
    log(`extensions updated: ${Object.keys(clean).length} overrides`);
    return sendJson(res, 200, settingsPayload());
  }
  if (method === 'POST' && pathname === '/api/reveal') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const result = await handleReveal(body);
    return sendJson(res, result.status, result.body);
  }
  if (method === 'POST' && pathname === '/api/open-external') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const result = await handleOpenExternal(body);
    return sendJson(res, result.status, result.body);
  }
  if (method === 'POST' && pathname === '/api/office-preview') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const result = await convertOffice(body.path);
    if (!result.ok) return sendJson(res, result.status || 400, result);
    return sendJson(res, 200, result);
  }
  if (method === 'POST' && pathname === '/api/resolve') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const cwd = typeof body.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : lastHookCwd(STATE_DIR);
    const roots = Array.isArray(body.roots) ? body.roots.filter((x) => typeof x === 'string' && x.trim()) : [];
    const sessionId = typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : '';
    const result = resolveRequest({ raw: body.path, cwd, roots, sessionId });
    if (!result.ok) return sendJson(res, result.code === 'notFound' ? 404 : 400, result);
    return sendJson(res, 200, result);
  }
  if (method === 'POST' && pathname === '/api/associations') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const result = await handleAssociations(body);
    return sendJson(res, result.status, result.body);
  }
  if (method === 'POST' && pathname === '/api/open-with') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const result = await handleOpenWith(body);
    return sendJson(res, result.status, result.body);
  }
  return sendJson(res, 404, { ok: false, error: 'not found' });
}

const server = http.createServer(async (req, res) => {
  try {
    if (!isAllowedHost(req.headers.host)) return sendJson(res, 403, { error: 'forbidden host' });
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    const pathname = url.pathname;

    if (req.method === 'OPTIONS') {
      if (!applyCors(req, res)) return sendJson(res, 403, { error: 'forbidden origin' });
      res.writeHead(204, { 'content-length': '0' });
      return res.end();
    }

    if (pathname === '/healthz') {
      return sendJson(res, 200, { ok: true, app: 'preview-plus', pid: process.pid });
    }

    if (pathname === '/api/panel-token' && req.method === 'GET') {
      if (!applyCors(req, res)) return sendJson(res, 403, { error: 'forbidden origin' });
      return sendJson(res, 200, { token: state.token, port: PORT });
    }

    if (pathname.startsWith('/api/')) {
      if (originForbidden(req)) return sendJson(res, 403, { error: 'forbidden origin' });
      applyCors(req, res);
      if (!bearerOk(req)) return sendJson(res, 401, { error: 'unauthorized' });
      return await handleApi(req, res, pathname);
    }

    return sendJson(res, 404, { error: 'not found' });
  } catch (error) {
    log(`request error: ${error?.stack ?? error}`);
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: String((error && error.message) || error) });
    else res.destroy();
  }
});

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
process.on('exit', (code) => log(`preview bridge exiting (code ${code})`));

ensureStateDir();
try { pruneCache(); } catch (error) { log(`startup prune failed: ${error?.message ?? error}`); }
startWatching();
server.listen(PORT, HOST, () => {
  log(`preview-plus bridge listening on http://${HOST}:${PORT}`);
});
