// Read-only scanner for Kimi Code skills and MCP servers.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const KIMI_HOME = process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
const STATE_DIR = process.env.CAPABILITY_VIEWER_STATE || path.join(KIMI_HOME, 'capability-viewer');
const ACTIVE_FILE = path.join(STATE_DIR, 'active.json');
const CACHE_TTL_MS = 30000;
const MAX_SKILL_BYTES = 512 * 1024;
const MAX_DIRS = 4000;
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.github', '.claude-plugin', '__pycache__', '.venv', 'venv',
  'dist', 'build', 'coverage', '.next', '.cache', 'target',
]);
const cache = new Map();

function normKey(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isDir(dir) {
  try { return fs.statSync(dir).isDirectory(); } catch { return false; }
}

function isFile(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

function readJson(file) {
  try {
    return { value: JSON.parse(fs.readFileSync(file, 'utf8')), error: '' };
  } catch (error) {
    if (error && error.code === 'ENOENT') return { value: null, error: '' };
    return { value: null, error: String(error?.message || error) };
  }
}

function unquote(value) {
  const text = String(value || '').trim();
  if (text.length >= 2 && text[0] === '"' && text[text.length - 1] === '"') {
    try { return JSON.parse(text); } catch { return text.slice(1, -1); }
  }
  if (text.length >= 2 && text[0] === "'" && text[text.length - 1] === "'") {
    return text.slice(1, -1).replace(/''/g, "'");
  }
  return text;
}

export function parseFrontmatter(text) {
  const raw = String(text || '').replace(/^\uFEFF/, '');
  const lines = raw.split(/\r?\n/);
  if (!lines.length || lines[0].trim() !== '---') return {};
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') { end = i; break; }
  }
  if (end < 0) return {};
  const out = {};
  let key = '';
  let block = [];
  const flush = () => {
    if (!key) return;
    if (block.length) {
      const joined = block.map((x) => x.trim()).filter(Boolean).join(' ');
      if (joined) out[key] = joined;
    }
    key = '';
    block = [];
  };
  for (let i = 1; i < end; i += 1) {
    const line = lines[i];
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (match && !/^\s/.test(line)) {
      flush();
      const k = match[1];
      const v = match[2].trim();
      if (v === '|' || v === '>' || v === '|-' || v === '>-') {
        key = k;
        block = [];
      } else if (v === '') {
        key = k;
        block = [];
      } else {
        out[k] = unquote(v);
      }
      continue;
    }
    if (key && /^\s+/.test(line)) block.push(line);
  }
  flush();
  return out;
}

function walkSkillFiles(root) {
  const files = [];
  if (!root || !isDir(root)) return files;
  if (isFile(path.join(root, 'SKILL.md'))) return [path.join(root, 'SKILL.md')];
  let visited = 0;
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift();
    visited += 1;
    if (visited > MAX_DIRS) break;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    let hasSkill = false;
    for (const entry of entries) {
      if (entry.name === 'SKILL.md' && entry.isFile()) { hasSkill = true; break; }
    }
    if (hasSkill && depth > 0) {
      files.push(path.join(dir, 'SKILL.md'));
      continue;
    }
    if (depth >= 4) continue;
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const name = entry.name;
      if (name.startsWith('.') || SKIP_DIRS.has(name)) continue;
      queue.push({ dir: path.join(dir, name), depth: depth + 1 });
    }
  }
  return files;
}

function pluginEntries() {
  const installed = readJson(path.join(KIMI_HOME, 'plugins', 'installed.json'));
  const list = installed.value && Array.isArray(installed.value.plugins) ? installed.value.plugins : [];
  const out = [];
  for (const plugin of list) {
    if (!plugin || typeof plugin !== 'object') continue;
    const root = plugin.root ? path.resolve(String(plugin.root)) : '';
    if (!root || !isDir(root)) continue;
    const manifestPath = path.join(root, 'kimi.plugin.json');
    const manifest = readJson(manifestPath).value || {};
    out.push({
      id: String(plugin.id || manifest.name || path.basename(root)),
      root,
      enabled: plugin.enabled !== false,
      manifest,
      displayName: String((manifest.interface && manifest.interface.displayName) || manifest.name || plugin.id || path.basename(root)),
    });
  }
  return out;
}

function normalizeList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map((x) => String(x || '').trim()).filter(Boolean);
  if (typeof value === 'string') return [value.trim()].filter(Boolean);
  return [];
}

const BUILTIN_TTL_MS = 5 * 60 * 1000;
const BUILTIN_CACHE = { at: 0, skills: [] };
const BUILTIN_CONTENT = new Map();

function asarCandidates() {
  const list = [];
  if (process.env.KIMI_CODE_ASAR) list.push(process.env.KIMI_CODE_ASAR);
  if (process.env.KIMI_CODE_DESKTOP_DIST) {
    list.push(path.resolve(process.env.KIMI_CODE_DESKTOP_DIST, '..', 'app.asar'));
  }
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    list.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Kimi Code', 'resources', 'app.asar'));
  }
  if (process.platform === 'darwin') {
    list.push('/Applications/Kimi Code.app/Contents/Resources/app.asar');
  }
  list.push(
    '/opt/Kimi Code/resources/app.asar',
    '/usr/lib/kimi-code/resources/app.asar',
    '/usr/share/kimi-code/resources/app.asar',
  );
  return list;
}

function openAsar(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    const headerSize = head.readUInt32LE(4);
    const jsonLen = head.readUInt32LE(12);
    if (!headerSize || !jsonLen || jsonLen > 64 * 1024 * 1024) throw new Error('bad asar header');
    const jsonBuf = Buffer.alloc(jsonLen);
    fs.readSync(fd, jsonBuf, 0, jsonLen, 16);
    const header = JSON.parse(jsonBuf.toString('utf8'));
    return { fd, base: 8 + headerSize, header };
  } catch {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    return null;
  }
}

function readAsarEntry(asar, entry) {
  const size = Number(entry && entry.size);
  const offset = Number(entry && entry.offset);
  if (!Number.isFinite(size) || !Number.isFinite(offset) || size < 0) return Buffer.alloc(0);
  const buf = Buffer.alloc(size);
  fs.readSync(asar.fd, buf, 0, size, asar.base + offset);
  return buf;
}

function parseJsStringLiteral(text, start) {
  const quote = text[start];
  if (quote !== "'" && quote !== '"' && quote !== '`') return null;
  let out = '';
  for (let i = start + 1; i < text.length; i += 1) {
    const c = text[i];
    if (c === quote) return { value: out, end: i + 1 };
    if (c !== '\\') { out += c; continue; }
    const n = text[++i];
    if (n === undefined) return null;
    if (n === 'n') out += '\n';
    else if (n === 'r') out += '\r';
    else if (n === 't') out += '\t';
    else if (n === 'b') out += '\b';
    else if (n === 'f') out += '\f';
    else if (n === 'v') out += '\v';
    else if (n === '0') out += '\0';
    else if (n === 'x') {
      out += String.fromCharCode(parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (n === 'u') {
      if (text[i + 1] === '{') {
        const close = text.indexOf('}', i + 2);
        if (close < 0) return null;
        out += String.fromCodePoint(parseInt(text.slice(i + 2, close), 16));
        i = close;
      } else {
        out += String.fromCharCode(parseInt(text.slice(i + 1, i + 5), 16));
        i += 4;
      }
    } else if (n === '\n') { /* line continuation */ }
    else if (n === '\r') { if (text[i + 1] === '\n') i += 1; }
    else out += n;
  }
  return null;
}

function findBuiltinController(asar) {
  const out = asar.header && asar.header.files && asar.header.files.out && asar.header.files.out.files;
  if (!out) return '';
  for (const [name, entry] of Object.entries(out)) {
    if (!/\.(cjs|js|mjs)$/.test(name) || !entry || !entry.size) continue;
    if (Number(entry.size) > 32 * 1024 * 1024) continue;
    let text = '';
    try { text = readAsarEntry(asar, entry).toString('utf8'); } catch { continue; }
    if (text.includes('skillMdPath:`/builtin/skills/')) return text;
  }
  return '';
}

function collectBuiltinSkills() {
  if (BUILTIN_CACHE.at && Date.now() - BUILTIN_CACHE.at < BUILTIN_TTL_MS) return BUILTIN_CACHE.skills;
  const skills = [];
  BUILTIN_CONTENT.clear();
  for (const file of asarCandidates()) {
    if (!isFile(file)) continue;
    const asar = openAsar(file);
    if (!asar) continue;
    try {
      const text = findBuiltinController(asar);
      if (!text) continue;
      const re = /skillMdPath:`\/builtin\/skills\/([a-z0-9-]+)\.md`,skillDirName:`[^`]+`,source:`builtin`,text:([A-Za-z0-9_$]+)/g;
      let match;
      while ((match = re.exec(text))) {
        const name = match[1];
        const ident = match[2];
        const before = text.slice(0, match.index);
        const defRe = new RegExp('(?:var|const|let)\\s+' + ident.replace(/\$/g, '\\$') + '\\s*=\\s*');
        const defMatch = defRe.exec(before);
        if (!defMatch) continue;
        const start = defMatch.index + defMatch[0].length;
        const lit = parseJsStringLiteral(text, start);
        if (!lit) continue;
        const fm = parseFrontmatter(lit.value);
        const id = 'builtin://' + name;
        BUILTIN_CONTENT.set(id, lit.value);
        skills.push({
          id,
          name: String(fm.name || name),
          description: String(fm.description || ''),
          scope: 'global',
          source: 'Kimi Code 内置',
          pluginId: '',
          pluginName: '',
          enabled: true,
          builtin: true,
          path: id,
          dir: id,
          mtimeMs: 0,
        });
      }
      if (skills.length) break;
    } finally {
      try { fs.closeSync(asar.fd); } catch { /* ignore */ }
    }
  }
  BUILTIN_CACHE.at = Date.now();
  BUILTIN_CACHE.skills = skills;
  return skills;
}

function collectSkills(cwd) {
  const roots = [];
  roots.push({ scope: 'user', source: '~/.kimi-code/skills', dir: path.join(KIMI_HOME, 'skills') });
  if (cwd) {
    roots.push({ scope: 'project', source: '.kimi-code/skills', dir: path.join(cwd, '.kimi-code', 'skills') });
    roots.push({ scope: 'project', source: '.agents/skills', dir: path.join(cwd, '.agents', 'skills') });
  }
  roots.push({ scope: 'global', source: '~/.agents/skills', dir: path.join(os.homedir(), '.agents', 'skills') });

  const items = [];
  const seen = new Set();
  const addSkill = (file, meta) => {
    const key = normKey(file);
    if (seen.has(key)) return;
    seen.add(key);
    let text = '';
    try { text = fs.readFileSync(file, 'utf8').slice(0, 64 * 1024); } catch { /* unreadable */ }
    const fm = parseFrontmatter(text);
    const dir = path.dirname(file);
    const name = String(fm.name || path.basename(dir));
    let stat = null;
    try { stat = fs.statSync(file); } catch { /* ignore */ }
    items.push({
      id: key,
      name,
      description: String(fm.description || ''),
      scope: meta.scope,
      source: meta.source,
      pluginId: meta.pluginId || '',
      pluginName: meta.pluginName || '',
      enabled: meta.enabled !== false,
      path: path.resolve(file),
      dir: path.resolve(dir),
      mtimeMs: stat ? stat.mtimeMs : 0,
    });
  };

  for (const root of roots) {
    for (const file of walkSkillFiles(root.dir)) {
      addSkill(file, { scope: root.scope, source: root.source });
    }
  }

  for (const builtin of collectBuiltinSkills()) {
    const key = builtin.id;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(builtin);
  }

  const rank = { user: 0, project: 1, global: 2 };
  items.sort((a, b) => (rank[a.scope] - rank[b.scope]) || a.name.localeCompare(b.name));
  return items;
}

const SECRET_FLAG = /^(--?)(token|key|api[-_]?key|secret|password|passwd|auth|authorization)$/i;
const SECRET_WORD = /(token|secret|password|passwd|api[-_]?key|authorization|bearer)/i;
const SECRET_VALUE = /^(sk-|ghp_|gho_|xox[bp]-|Bearer\s)/i;

function maskArgs(args) {
  const list = Array.isArray(args) ? args.map((x) => String(x)) : [];
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const eq = /^([^=]+)=(.*)$/.exec(item);
    if (eq && SECRET_WORD.test(eq[1])) {
      out.push(eq[1] + '=***');
      continue;
    }
    if (SECRET_FLAG.test(item)) {
      out.push(item);
      if (i + 1 < list.length) { out.push('***'); i += 1; }
      continue;
    }
    if (SECRET_VALUE.test(item) || /^[A-Za-z0-9+/_=-]{32,}$/.test(item)) {
      out.push('***');
      continue;
    }
    out.push(item);
  }
  return out;
}

function maskUrl(value) {
  const raw = String(value || '');
  if (!raw) return '';
  try {
    const url = new URL(raw);
    for (const key of Array.from(url.searchParams.keys())) {
      if (SECRET_WORD.test(key)) url.searchParams.set(key, '***');
    }
    return url.toString().replace(/%2A%2A%2A/g, '***');
  } catch {
    return raw.replace(/([?&][^=]*(?:token|key|secret|password|auth)[^=]*=)[^&]*/gi, '$1***');
  }
}

function normalizeServers(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw
      .filter((x) => x && typeof x === 'object')
      .map((x, i) => [String(x.name || x.id || ('server-' + (i + 1))), x]);
  }
  if (typeof raw === 'object') return Object.entries(raw).filter(([, v]) => v && typeof v === 'object');
  return [];
}

function mcpItem(name, config, meta) {
  const type = String(config.type || config.transport || '').toLowerCase();
  const url = config.url || config.serverUrl || config.endpoint || '';
  const transport = type || (url ? 'http' : 'stdio');
  const env = config.env && typeof config.env === 'object' ? config.env : {};
  const headers = config.headers && typeof config.headers === 'object' ? config.headers : {};
  const enabledTools = Array.isArray(config.enabledTools) ? config.enabledTools.map(String) : [];
  const disabledTools = Array.isArray(config.disabledTools) ? config.disabledTools.map(String) : [];
  const args = maskArgs(config.args);
  const command = config.command ? String(config.command) : '';
  const enabled = meta.enabled !== false && config.enabled !== false && config.disabled !== true;
  return {
    id: [meta.scope, meta.source, name].join(':'),
    name: String(name),
    scope: meta.scope,
    source: meta.source,
    file: meta.file || '',
    pluginId: meta.pluginId || '',
    pluginName: meta.pluginName || '',
    enabled,
    transport,
    command,
    args,
    cwd: config.cwd ? String(config.cwd) : '',
    url: maskUrl(url),
    envKeys: Object.keys(env),
    headerKeys: Object.keys(headers),
    enabledTools,
    disabledTools,
    toolTimeoutMs: Number.isFinite(Number(config.toolTimeoutMs)) ? Number(config.toolTimeoutMs) : null,
  };
}

function collectMcp(cwd, warnings) {
  const items = [];
  const seen = new Set();
  const pushItem = (item) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    items.push(item);
  };
  const loadFile = (file, scope, source) => {
    if (!file || !isFile(file)) return;
    const parsed = readJson(file);
    if (parsed.error) {
      warnings.push({ source, file, error: parsed.error });
      return;
    }
    const servers = normalizeServers(parsed.value && parsed.value.mcpServers);
    for (const [name, config] of servers) {
      pushItem(mcpItem(name, config, { scope, source, file }));
    }
  };

  if (cwd) {
    loadFile(path.join(cwd, '.mcp.json'), 'project', '.mcp.json');
    loadFile(path.join(cwd, '.kimi-code', 'mcp.json'), 'project', '.kimi-code/mcp.json');
  }
  loadFile(path.join(KIMI_HOME, 'mcp.json'), 'user', '~/.kimi-code/mcp.json');

  for (const plugin of pluginEntries()) {
    const servers = normalizeServers(plugin.manifest && plugin.manifest.mcpServers);
    const manifestPath = path.join(plugin.root, 'kimi.plugin.json');
    for (const [name, config] of servers) {
      pushItem(mcpItem(name, config, {
        scope: 'global',
        source: plugin.displayName,
        file: manifestPath,
        pluginId: plugin.id,
        pluginName: plugin.displayName,
        enabled: plugin.enabled,
      }));
    }
  }

  const rank = { user: 0, project: 1, global: 2 };
  items.sort((a, b) => (rank[a.scope] - rank[b.scope]) || a.name.localeCompare(b.name));
  return items;
}

export function resolveCwd(sessionId) {
  const files = [
    ACTIVE_FILE,
    path.join(KIMI_HOME, 'preview-plus', 'active.json'),
    path.join(KIMI_HOME, 'usage-monitor', 'active.json'),
  ];
  const maps = [];
  for (const file of files) {
    const data = readJson(file).value;
    if (data && data.sessions && typeof data.sessions === 'object') maps.push(data.sessions);
  }
  if (sessionId) {
    for (const sessions of maps) {
      const rec = sessions[sessionId];
      if (rec && typeof rec.cwd === 'string' && rec.cwd && isDir(rec.cwd)) return path.resolve(rec.cwd);
    }
  }
  let cwd = '';
  let bestAt = -1;
  for (const sessions of maps) {
    for (const rec of Object.values(sessions)) {
      if (!rec || typeof rec.cwd !== 'string' || !rec.cwd) continue;
      const at = Number(rec.at) || 0;
      if (at > bestAt && isDir(rec.cwd)) { bestAt = at; cwd = rec.cwd; }
    }
  }
  return cwd ? path.resolve(cwd) : '';
}

export function collectCapabilities({ sessionId } = {}) {
  const cwd = resolveCwd(sessionId);
  const cacheKey = cwd || '(none)';
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;
  const warnings = [];
  const data = {
    ok: true,
    cwd,
    scannedAt: new Date().toISOString(),
    skills: collectSkills(cwd),
    mcp: collectMcp(cwd, warnings),
    warnings,
  };
  cache.set(cacheKey, { at: Date.now(), data });
  return data;
}

export function readSkill(sessionId, filePath) {
  if (!filePath) return null;
  const data = collectCapabilities({ sessionId });
  const isBuiltin = String(filePath).startsWith('builtin://');
  const target = isBuiltin ? filePath : normKey(filePath);
  const skill = data.skills.find((s) => (isBuiltin ? s.path === target : normKey(s.path) === target));
  if (!skill) return null;
  if (skill.builtin) {
    let content = BUILTIN_CONTENT.get(skill.path);
    if (content == null) {
      collectBuiltinSkills();
      content = BUILTIN_CONTENT.get(skill.path);
    }
    if (content == null) return { ok: false, error: '内置 Skill 内容未找到' };
    if (content.length > MAX_SKILL_BYTES) content = content.slice(0, MAX_SKILL_BYTES) + '\n\n…（内容过长，已截断）';
    return { ok: true, skill, content };
  }
  let content = '';
  try {
    const stat = fs.statSync(skill.path);
    if (stat.size > MAX_SKILL_BYTES) {
      content = fs.readFileSync(skill.path, 'utf8').slice(0, MAX_SKILL_BYTES) + '\n\n…（内容过长，已截断）';
    } else {
      content = fs.readFileSync(skill.path, 'utf8');
    }
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
  return { ok: true, skill, content };
}
