import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { STATE_DIR, log } from './config.mjs';

const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PS_SCRIPT = path.join(BRIDGE_DIR, 'office-com.ps1');
const CACHE_DIR = path.join(STATE_DIR, 'cache', 'office');
const INDEX_FILE = path.join(CACHE_DIR, 'index.json');
const MAX_CACHE_FILES = 60;
const MAX_CACHE_AGE_MS = 7 * 24 * 3600 * 1000;
const CONVERT_TIMEOUT_MS = 90000;

const KIND_BY_EXT = {
  '.doc': 'word', '.docx': 'word', '.docm': 'word', '.rtf': 'word', '.odt': 'word',
  '.xls': 'excel', '.xlsx': 'excel', '.xlsm': 'excel', '.xlsb': 'excel', '.ods': 'excel',
  '.ppt': 'ppt', '.pptx': 'ppt', '.pptm': 'ppt', '.pps': 'ppt', '.ppsx': 'ppt', '.odp': 'ppt',
};

export function officeKind(filePath) {
  return KIND_BY_EXT[path.extname(String(filePath || '')).toLowerCase()] || '';
}

export function findSoffice() {
  const env = process.env.PREVIEW_PLUS_SOFFICE;
  if (env && fs.existsSync(env)) return env;
  const candidates = [
    'C:/Program Files/LibreOffice/program/soffice.exe',
    'C:/Program Files (x86)/LibreOffice/program/soffice.exe',
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    '/usr/bin/soffice',
    '/usr/local/bin/soffice',
    '/snap/bin/libreoffice',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  if (process.platform !== 'win32') {
    try {
      const r = spawnSync('which', ['soffice'], { encoding: 'utf8', timeout: 2000 });
      const p = String(r.stdout || '').trim().split(/\r?\n/)[0];
      if (p && fs.existsSync(p)) return p;
    } catch { /* ignore */ }
  }
  return '';
}

export function hasSoffice() {
  return Boolean(findSoffice());
}

export function hasLocalOffice() {
  if (process.platform === 'win32') {
    const bases = [
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
      'C:/Program Files',
      'C:/Program Files (x86)',
    ].filter(Boolean);
    const dirs = [
      'Microsoft Office/root/Office16',
      'Microsoft Office/Office16',
      'Microsoft Office/root/Office15',
      'Microsoft Office/Office15',
      'Microsoft Office/root/Office14',
    ];
    const exes = ['WINWORD.EXE', 'EXCEL.EXE', 'POWERPNT.EXE'];
    for (const base of bases) {
      for (const dir of dirs) {
        for (const exe of exes) {
          try {
            if (fs.existsSync(path.join(base, dir, exe))) return true;
          } catch { /* ignore */ }
        }
      }
    }
    return false;
  }
  if (process.platform === 'darwin') {
    return [
      '/Applications/Microsoft Word.app',
      '/Applications/Microsoft Excel.app',
      '/Applications/Microsoft PowerPoint.app',
    ].some((p) => fs.existsSync(p));
  }
  return false;
}

function isValidPdf(filePath) {
  let fd;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 5) return false;
    fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(5);
    const read = fs.readSync(fd, head, 0, 5, 0);
    return read === 5 && head.toString('latin1') === '%PDF-';
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function loadIndex() {
  try {
    const doc = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
    if (doc && typeof doc === 'object' && doc.entries && typeof doc.entries === 'object') return doc.entries;
  } catch { /* missing or corrupt */ }
  return {};
}

function saveIndex(entries) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const tmp = `${INDEX_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ entries }, null, 2));
    fs.renameSync(tmp, INDEX_FILE);
  } catch (error) {
    log(`failed to save cache index: ${error?.message ?? error}`);
  }
}

function recordCacheMeta(hash, inputPath, stat, engine) {
  const entries = loadIndex();
  entries[hash] = {
    source: inputPath,
    sourceMtimeMs: stat.mtimeMs,
    sourceSize: stat.size,
    createdAt: new Date().toISOString(),
    engine,
  };
  saveIndex(entries);
}

// A cache entry is protected when the source file has been modified since it
// was converted: the user edited the file, so the older PDF is kept as-is and
// excluded from the max-count / max-age cleanup.
function sourceModifiedSince(meta) {
  if (!meta || typeof meta.source !== 'string' || !meta.source) return false;
  let stat;
  try { stat = fs.statSync(meta.source); } catch { return false; }
  if (!stat.isFile()) return false;
  return stat.mtimeMs !== meta.sourceMtimeMs || stat.size !== meta.sourceSize;
}

export function pruneCache() {
  let names;
  try { names = fs.readdirSync(CACHE_DIR).filter((n) => n.endsWith('.pdf')); } catch { return; }
  const entries = loadIndex();
  const rows = names.map((name) => {
    const filePath = path.join(CACHE_DIR, name);
    try {
      const stat = fs.statSync(filePath);
      return { name, hash: name.slice(0, -4), filePath, mtimeMs: stat.mtimeMs };
    } catch { return null; }
  }).filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs);

  const now = Date.now();
  const present = new Set();
  let kept = 0;
  let changed = false;

  for (const row of rows) {
    present.add(row.hash);
    if (sourceModifiedSince(entries[row.hash])) continue;
    if (kept >= MAX_CACHE_FILES || now - row.mtimeMs > MAX_CACHE_AGE_MS) {
      try { fs.rmSync(row.filePath, { force: true }); } catch { continue; }
      delete entries[row.hash];
      changed = true;
    } else {
      kept += 1;
    }
  }
  for (const hash of Object.keys(entries)) {
    if (!present.has(hash)) {
      delete entries[hash];
      changed = true;
    }
  }
  if (changed) saveIndex(entries);
}

function runProcess(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: String((error && error.message) || error), timedOut: false });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) {
        try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }); } catch { /* ignore */ }
      } else {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
      finish(-1);
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (error) => {
      stderr += String((error && error.message) || error);
      finish(-1);
    });
    child.on('close', (code) => finish(code == null ? -1 : code));
  });
}

async function convertWithSoffice(soffice, inputPath, outPath) {
  const tmpDir = `${outPath}.src`;
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  try {
    const r = await runProcess(soffice, ['--headless', '--norestore', '--convert-to', 'pdf', '--outdir', tmpDir, inputPath], CONVERT_TIMEOUT_MS);
    if (r.timedOut) return { ok: false, error: 'LibreOffice 转换超时' };
    const produced = path.join(tmpDir, path.basename(inputPath).replace(/\.[^.]+$/, '') + '.pdf');
    if (r.code === 0 && isValidPdf(produced)) {
      fs.renameSync(produced, outPath);
      return { ok: true };
    }
    const detail = (r.stderr || r.stdout || '').trim().slice(0, 300);
    return { ok: false, error: detail || 'LibreOffice 转换失败' };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function convertWithOfficeCom(kind, inputPath, outPath) {
  if (process.platform !== 'win32') return { ok: false, error: 'Office COM 仅支持 Windows' };
  const shell = process.env.PREVIEW_PLUS_POWERSHELL || 'powershell.exe';
  const r = await runProcess(shell, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', PS_SCRIPT,
    '-Kind', kind,
    '-InputPath', inputPath,
    '-OutputPath', outPath,
  ], CONVERT_TIMEOUT_MS);
  if (r.timedOut) return { ok: false, error: 'Office 转换超时，请确认文件未被其他程序占用' };
  if (r.code === 0 && isValidPdf(outPath)) return { ok: true };
  const detail = [r.stderr, r.stdout].filter(Boolean).join('\n').trim().slice(0, 400);
  return { ok: false, error: detail || 'Office 转换失败' };
}

let queue = Promise.resolve();
function enqueue(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

const inflight = new Map();

async function doConvert(inputPath, kind, outPath) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const soffice = findSoffice();
  if (soffice) {
    const r = await convertWithSoffice(soffice, inputPath, outPath);
    if (r.ok) return { ok: true, engine: 'libreoffice' };
    log(`libreoffice convert failed: ${r.error}`);
  }
  const com = await convertWithOfficeCom(kind, inputPath, outPath);
  if (com.ok) return { ok: true, engine: 'office-com' };
  log(`office com convert failed: ${com.error}`);
  return {
    ok: false,
    error: soffice
      ? `Office 文件转换失败：${com.error}`
      : `Office 文件转换失败（需要安装 Microsoft Office 或 LibreOffice）：${com.error}`,
  };
}

export async function convertOffice(rawPath) {
  const raw = String(rawPath || '').trim();
  if (!raw) return { ok: false, status: 400, code: 'badPath', error: '缺少文件路径' };
  const inputPath = path.resolve(raw);
  const kind = officeKind(inputPath);
  if (!kind) return { ok: false, status: 400, code: 'unsupported', error: '不支持的 Office 文件类型' };
  let stat;
  try { stat = fs.statSync(inputPath); } catch { return { ok: false, status: 404, code: 'notFound', error: '文件不存在' }; }
  if (!stat.isFile()) return { ok: false, status: 400, code: 'notFile', error: '路径不是文件' };

  const hash = crypto.createHash('sha1')
    .update(`${inputPath}|${stat.mtimeMs}|${stat.size}|${kind}`)
    .digest('hex')
    .slice(0, 20);
  const outPath = path.join(CACHE_DIR, `${hash}.pdf`);

  if (isValidPdf(outPath)) {
    const entries = loadIndex();
    if (!entries[hash]) recordCacheMeta(hash, inputPath, stat, 'cache');
    return { ok: true, path: outPath, cached: true, engine: 'cache' };
  }
  try {
    if (fs.existsSync(outPath)) fs.rmSync(outPath, { force: true });
  } catch { /* ignore */ }

  if (inflight.has(outPath)) return inflight.get(outPath);

  const task = enqueue(async () => {
    if (isValidPdf(outPath)) return { ok: true, path: outPath, cached: true, engine: 'cache' };
    const started = Date.now();
    const result = await doConvert(inputPath, kind, outPath);
    if (result.ok && isValidPdf(outPath)) {
      recordCacheMeta(hash, inputPath, stat, result.engine);
      log(`office converted (${result.engine}) in ${Date.now() - started}ms: ${inputPath} -> ${outPath}`);
      pruneCache();
      return { ok: true, path: outPath, cached: false, engine: result.engine };
    }
    try { if (fs.existsSync(outPath)) fs.rmSync(outPath, { force: true }); } catch { /* ignore */ }
    return { ok: false, status: 500, code: 'convertFailed', error: result.ok ? '生成的 PDF 无效' : result.error };
  });

  inflight.set(outPath, task);
  try {
    return await task;
  } finally {
    inflight.delete(outPath);
  }
}
