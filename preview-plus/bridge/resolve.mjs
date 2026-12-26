import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROJECTS_FILE } from './config.mjs';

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
  if (/^[a-zA-Z]:[\\/]/.test(s) || s.startsWith('\\\\') || s.startsWith('~/') || s.startsWith('./') || s.startsWith('../')) return true;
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

function candidateRoots({ cwd, roots }) {
  const out = [];
  const add = (value) => {
    if (typeof value !== 'string' || value.trim() === '') return;
    const resolved = path.resolve(value.trim());
    if (!out.includes(resolved)) out.push(resolved);
    const parent = path.dirname(resolved);
    if (parent !== resolved && !out.includes(parent)) out.push(parent);
  };
  add(cwd);
  if (Array.isArray(roots)) for (const r of roots) add(r);
  for (const r of readProjectRoots()) add(r);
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

export function resolveRequest({ raw, cwd, roots }) {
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
    const base = path.basename(file);
    if (base && base.includes('.')) {
      const matches = searchByName(base, rootList.slice(0, 8));
      if (matches.length === 1) {
        hit = matches[0];
        hitRoot = rootList.find((r) => {
          const rel = path.relative(r, hit);
          return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
        }) || '';
      } else if (matches.length > 1) {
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
