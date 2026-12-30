import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROJECTS_FILE, KIMI_HOME } from './config.mjs';

const SKIP_DIRS = new Set([
  '.git', '.svn', '.hg', 'node_modules', '__pycache__', '.venv', 'venv', 'env',
  '$recycle.bin', 'appdata', 'library', 'system volume information', '.next',
  '.nuxt', '.cache', '.turbo', 'dist', 'build', 'out', 'target', 'coverage',
]);
const MAX_SEARCH_DIRS = 6000;
const MAX_SEARCH_DEPTH = 6;
const MAX_MATCHES = 20;

export function stripLineSuffix(input) {
  let file = String(input || '').trim();
  let line;
  let column;
  let m = /(.*?):(\d+)(?::(\d+))?$/.exec(file);
  if (m && !/^[A-Za-z]$/.test(m[1])) {
    file = m[1];
    line = Number(m[2]) || undefined;
    column = Number(m[3]) || undefined;
  } else {
    m = /(.*?)#L(\d+)(?:-L?\d+)?$/i.exec(file);
    if (m) {
      file = m[1];
      line = Number(m[2]) || undefined;
    }
  }
  return { file, line, column };
}

export function cleanRawPath(raw) {
  let value = String(raw || '').trim();
  if (!value) return { file: '', line: undefined, column: undefined };
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")) || (value.startsWith('<') && value.endsWith('>'))) {
    value = value.slice(1, -1).trim();
  }
  if (/^file:\/\//i.test(value)) {
    try {
      const u = new URL(value);
      let p = decodeURIComponent(u.pathname || '');
      if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
      value = p;
    } catch { /* keep raw */ }
  } else if (/%[0-9a-fA-F]{2}/.test(value)) {
    try { value = decodeURIComponent(value); } catch { /* keep raw */ }
  }
  const parsed = stripLineSuffix(value);
  value = parsed.file.trim();
  value = value.replace(/\\([\\])/g, '$1');
  value = value.replace(/[.,;]+$/, '');
  if (value.startsWith('~' + path.sep) || value === '~' || value.startsWith('~/') || value.startsWith('~\\')) {
    value = path.join(os.homedir(), value.slice(1).replace(/^[\\/]/, ''));
  }
  return { file: value, line: parsed.line, column: parsed.column };
}

export function isLikelyPath(value) {
  const s = String(value || '').trim();
  if (!s || s.length > 500 || /[\r\n]/.test(s)) return false;
  if (/^(https?:|mailto:|tel:|data:|javascript:)/i.test(s)) return false;
  if (/^\.[A-Za-z0-9]{1,10}(\s*[\/,、|]\s*\.[A-Za-z0-9]{1,10})+$/.test(s)) return false;
  if (/^[a-zA-Z]:[\\/]/.test(s) || s.startsWith('\\\\') || s.startsWith('~/') || s.startsWith('./') || s.startsWith('../')) return true;
  if (/^\.[A-Za-z0-9]{1,10}$/.test(s)) return false;
  if (/\.[A-Za-z0-9]{1,10}(?::\d+(?::\d+)?|#L\d+)?$/.test(s)) {
    if (!/[\\/]/.test(s) && /\.\d+(?::\d+)?$/.test(s)) return false;
    return true;
  }
  if (/[\\/]/.test(s) && !/^[/\\]/.test(s) && !/\s/.test(s) && !s.startsWith('-')) return true;
  return false;
}

export function readProjectRoots() {
  try {
    const doc = JSON.parse(fs.readFileSync(PROJECTS_FILE, 'utf8'));
    const projects = doc && typeof doc.projects === 'object' && doc.projects ? Object.values(doc.projects) : [];
    return projects
      .filter((p) => p && typeof p.root === 'string' && p.root.trim() !== '')
      .sort((a, b) => String(b.last_opened_at || '').localeCompare(String(a.last_opened_at || '')))
      .map((p) => p.root);
  } catch { return []; }
}

export function lastHookCwd(stateDir) {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(stateDir, 'active.json'), 'utf8'));
    const rows = Object.values(doc && doc.sessions ? doc.sessions : {});
    rows.sort((a, b) => (Number(b && b.at) || 0) - (Number(a && a.at) || 0));
    for (const row of rows) {
      if (row && typeof row.cwd === 'string' && row.cwd.trim() !== '') return row.cwd;
    }
  } catch { /* optional */ }
  return '';
}

export function fileInfo(absPath) {
  const stat = fs.statSync(absPath);
  return {
    path: absPath,
    name: path.basename(absPath),
    ext: path.extname(absPath).toLowerCase(),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    isFile: stat.isFile(),
    isDirectory: stat.isDirectory(),
  };
}

// Resolution is limited to the current conversation folder (cwd) and the
// current project/workspace roots. Parent directories and other recently
// opened projects are deliberately excluded so bare file names never trigger
// a machine-wide search.
function candidateRoots({ cwd, roots }) {
  const out = [];
  const add = (value) => {
    if (typeof value !== 'string' || value.trim() === '') return;
    const resolved = path.resolve(value.trim());
    if (!out.includes(resolved)) out.push(resolved);
  };
  add(cwd);
  if (Array.isArray(roots)) for (const r of roots) add(r);
  if (!out.length) {
    const recent = readProjectRoots();
    if (recent.length) add(recent[0]);
  }
  return out;
}

function searchRoots(rootList) {
  const home = os.homedir();
  const out = [];
  for (const r of rootList) {
    const resolved = path.resolve(r);
    if (resolved === path.parse(resolved).root) continue;
    if (resolved.toLowerCase() === home.toLowerCase()) continue;
    if (!out.includes(resolved)) out.push(resolved);
  }
  return out;
}

function relativeDisplay(absPath, roots, cwd) {
  const tryRoots = [cwd, ...roots].filter(Boolean);
  for (const root of tryRoots) {
    const rel = path.relative(root, absPath);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.replace(/\\/g, '/');
  }
  return absPath.replace(/\\/g, '/');
}

function searchByName(baseName, roots) {
  const target = baseName.toLowerCase();
  const matches = [];
  let visited = 0;
  for (const root of roots) {
    if (matches.length >= MAX_MATCHES || visited >= MAX_SEARCH_DIRS) break;
    let rootStat;
    try { rootStat = fs.statSync(root); } catch { continue; }
    if (!rootStat.isDirectory()) continue;
    const queue = [{ dir: root, depth: 0 }];
    while (queue.length && visited < MAX_SEARCH_DIRS && matches.length < MAX_MATCHES) {
      const { dir, depth } = queue.shift();
      visited += 1;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (matches.length >= MAX_MATCHES || visited >= MAX_SEARCH_DIRS) break;
        const full = path.join(dir, entry.name);
        if (entry.isFile()) {
          if (entry.name.toLowerCase() === target && !matches.includes(full)) matches.push(full);
        } else if (entry.isDirectory() && depth < MAX_SEARCH_DEPTH) {
          if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
          queue.push({ dir: full, depth: depth + 1 });
        }
      }
    }
  }
  return matches;
}

// ------------------------------------------------------ session-aware disambiguation
// Models often reference files by bare file name (e.g. `panel.js`). The session
// log (agents/<name>/wire.jsonl) records every tool call's real path, so we use
// the files this session actually touched to disambiguate before falling back
// to a repository-wide same-name search.
const SESSIONS_DIR = path.join(KIMI_HOME, 'sessions');
const sessionDirCache = new Map();
const wireCache = new Map();
const MAX_SESSION_MATCHES = 8;

function findSessionDir(sessionId) {
  if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{4,120}$/.test(sessionId)) return '';
  const cached = sessionDirCache.get(sessionId);
  if (cached) {
    try { if (fs.statSync(cached).isDirectory()) return cached; } catch { sessionDirCache.delete(sessionId); }
  }
  try {
    for (const ws of fs.readdirSync(SESSIONS_DIR)) {
      const dir = path.join(SESSIONS_DIR, ws, sessionId);
      try {
        if (fs.statSync(dir).isDirectory()) {
          sessionDirCache.set(sessionId, dir);
          return dir;
        }
      } catch { /* next workspace */ }
    }
  } catch { /* no sessions dir */ }
  return '';
}

function eventPath(ev) {
  const args = ev && ev.args && typeof ev.args === 'object' ? ev.args : null;
  const cands = [];
  if (args) {
    for (const key of ['path', 'file_path', 'filePath', 'target_file', 'file']) {
      if (typeof args[key] === 'string') cands.push(args[key]);
    }
  }
  if (ev && ev.display && typeof ev.display.path === 'string') cands.push(ev.display.path);
  for (const raw of cands) {
    const value = String(raw || '').trim();
    if (!value || value.length > 500 || /[\r\n]/.test(value)) continue;
    if (path.isAbsolute(value)) return path.resolve(value);
  }
  return '';
}

const INGEST_CHUNK = 4 * 1024 * 1024;

function ingestWire(wirePath) {
  let st = wireCache.get(wirePath);
  if (!st) {
    st = { offset: 0, times: new Map(), pending: null };
    wireCache.set(wirePath, st);
  }
  let stat;
  try { stat = fs.statSync(wirePath); } catch { return st; }
  if (stat.size < st.offset) { st.offset = 0; st.times.clear(); st.pending = null; }
  if (stat.size === st.offset) return st;
  let fd;
  try {
    fd = fs.openSync(wirePath, 'r');
    let pos = st.offset;
    while (pos < stat.size) {
      const len = Math.min(INGEST_CHUNK, stat.size - pos);
      const buf = Buffer.allocUnsafe(len);
      const read = fs.readSync(fd, buf, 0, len, pos);
      if (read <= 0) break;
      pos += read;
      let data = read === len ? buf : buf.subarray(0, read);
      if (st.pending && st.pending.length) {
        data = Buffer.concat([st.pending, data]);
        st.pending = null;
      }
      let start = 0;
      let nl;
      while ((nl = data.indexOf(0x0a, start)) !== -1) {
        const line = data.subarray(start, nl).toString('utf8').trim();
        start = nl + 1;
        if (!line || !line.includes('"tool.call"')) continue;
        let rec;
        try { rec = JSON.parse(line); } catch { continue; }
        const ev = rec && rec.event && rec.event.type === 'tool.call'
          ? rec.event
          : (rec && rec.type === 'tool.call' ? rec : null);
        if (!ev) continue;
        const p = eventPath(ev);
        if (!p) continue;
        const t = Number(rec.time) || Number(ev.time) || Date.now();
        const prev = st.times.get(p);
        if (prev === undefined || t > prev) st.times.set(p, t);
      }
      if (start < data.length) st.pending = Buffer.from(data.subarray(start));
    }
    st.offset = pos;
  } catch { /* ignore partial read */ } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
  return st;
}

export function sessionFilePaths(sessionId) {
  const dir = findSessionDir(sessionId);
  if (!dir) return [];
  const agentsDir = path.join(dir, 'agents');
  let agents;
  try { agents = fs.readdirSync(agentsDir, { withFileTypes: true }); } catch { return []; }
  const merged = new Map();
  for (const agent of agents) {
    if (!agent.isDirectory()) continue;
    const wire = path.join(agentsDir, agent.name, 'wire.jsonl');
    const st = ingestWire(wire);
    for (const [p, t] of st.times) {
      const prev = merged.get(p);
      if (prev === undefined || t > prev) merged.set(p, t);
    }
  }
  return [...merged.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([p]) => p);
}

function sessionMatches(file, sessionId) {
  if (!sessionId) return [];
  const paths = sessionFilePaths(sessionId);
  if (!paths.length) return [];
  const norm = file.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  const hasDir = norm.includes('/');
  const wantBase = path.basename(norm);
  const out = [];
  for (const p of paths) {
    const pNorm = p.replace(/\\/g, '/').toLowerCase();
    const match = hasDir ? pNorm.endsWith('/' + norm) : path.basename(pNorm) === wantBase;
    if (!match) continue;
    try {
      if (!fs.statSync(p).isFile()) continue;
    } catch { continue; }
    if (!out.includes(p)) out.push(p);
    if (out.length >= MAX_SESSION_MATCHES) break;
  }
  return out;
}

function ambiguousResult(matches, rootList, baseCwd, line, column) {
  return {
    ok: true,
    ambiguous: true,
    matches: matches.map((p) => {
      const info = fileInfo(p);
      return {
        ...info,
        displayPath: relativeDisplay(p, rootList, baseCwd),
        line,
        column,
        assumed: !!baseCwd && !p.startsWith(baseCwd),
      };
    }),
    line,
    column,
  };
}

export function resolveRequest({ raw, cwd, roots, sessionId }) {
  const { file, line, column } = cleanRawPath(raw);
  if (!file) return { ok: false, error: '路径为空' };
  const rootList = candidateRoots({ cwd, roots });
  const baseCwd = cwd ? path.resolve(cwd) : (rootList[0] || '');

  let hit = '';
  let hitRoot = '';

  if (path.isAbsolute(file)) {
    try {
      const st = fs.statSync(file);
      if (st.isDirectory()) return { ok: false, code: 'isDirectory', error: '这是目录，无法预览：' + file };
      if (st.isFile()) { hit = path.resolve(file); hitRoot = ''; }
    } catch { /* not found */ }
  } else {
    for (const root of rootList) {
      const candidate = path.resolve(root, file);
      try {
        const st = fs.statSync(candidate);
        if (st.isFile()) { hit = candidate; hitRoot = root; break; }
        if (st.isDirectory() && !hit) {
          return { ok: false, code: 'isDirectory', error: '这是目录，无法预览：' + candidate };
        }
      } catch { /* try next root */ }
    }
  }

  if (!hit && !path.isAbsolute(file)) {
    const fromSession = sessionMatches(file, sessionId);
    if (fromSession.length === 1) {
      hit = fromSession[0];
      hitRoot = rootList.find((r) => {
        const rel = path.relative(r, hit);
        return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
      }) || '';
    } else if (fromSession.length > 1) {
      return ambiguousResult(fromSession, rootList, baseCwd, line, column);
    }
  }

  if (!hit && !path.isAbsolute(file)) {
    const base = path.basename(file);
    if (base && base.includes('.')) {
      const matches = searchByName(base, searchRoots(rootList).slice(0, 4));
      if (matches.length === 1) {
        hit = matches[0];
        hitRoot = rootList.find((r) => {
          const rel = path.relative(r, hit);
          return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
        }) || '';
      } else if (matches.length > 1) {
        return ambiguousResult(matches, rootList, baseCwd, line, column);
      }
    }
  }

  if (!hit) {
    return { ok: false, code: 'notFound', error: '未在本地找到文件：' + file };
  }

  const info = fileInfo(hit);
  const assumed = !!hitRoot && !!baseCwd && path.resolve(hitRoot) !== path.resolve(baseCwd);
  return {
    ok: true,
    ...info,
    displayPath: relativeDisplay(hit, rootList, baseCwd),
    line,
    column,
    assumed,
    root: hitRoot || undefined,
  };
}

export function validateAbsolutePath(absPath) {
  if (typeof absPath !== 'string' || !absPath.trim()) return { ok: false, error: '路径为空' };
  const resolved = path.resolve(absPath);
  if (!path.isAbsolute(absPath)) return { ok: false, error: '需要绝对路径' };
  let stat;
  try { stat = fs.statSync(resolved); }
  catch { return { ok: false, code: 'notFound', error: '文件不存在或已被移动：' + resolved }; }
  if (stat.isDirectory()) return { ok: false, code: 'isDirectory', error: '这是目录，无法预览：' + resolved };
  if (!stat.isFile()) return { ok: false, error: '不是普通文件：' + resolved };
  return { ok: true, ...fileInfo(resolved) };
}
