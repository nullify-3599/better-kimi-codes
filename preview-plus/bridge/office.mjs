import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { STATE_DIR, log } from './config.mjs';

const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PS_SCRIPT = path.join(BRIDGE_DIR, 'office-com.ps1');
const CACHE_DIR = path.join(STATE_DIR, 'cache', 'office');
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

function findSoffice() {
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
    if (r.code === 0 && fs.existsSync(produced) && fs.statSync(produced).size > 0) {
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
  if (r.code === 0 && fs.existsSync(outPath) && fs.statSync(outPath).size > 0) return { ok: true };
  const detail = [r.stderr, r.stdout].filter(Boolean).join('\n').trim().slice(0, 400);
  return { ok: false, error: detail || 'Office 转换失败' };
}

function pruneCache() {
  let entries = [];
  try {
    entries = fs.readdirSync(CACHE_DIR)
      .filter((n) => n.endsWith('.pdf'))
      .map((n) => {
        const p = path.join(CACHE_DIR, n);
        try { const s = fs.statSync(p); return { p, mtimeMs: s.mtimeMs }; } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch { return; }
  const now = Date.now();
  entries.forEach((e, i) => {
    if (i >= MAX_CACHE_FILES || now - e.mtimeMs > MAX_CACHE_AGE_MS) {
      try { fs.rmSync(e.p, { force: true }); } catch { /* ignore */ }
    }
  });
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

  try {
    const cached = fs.statSync(outPath);
    if (cached.size > 0) return { ok: true, path: outPath, cached: true, engine: 'cache' };
  } catch { /* not cached */ }

  if (inflight.has(outPath)) return inflight.get(outPath);

  const task = enqueue(async () => {
    try {
      const cached = fs.statSync(outPath);
      if (cached.size > 0) return { ok: true, path: outPath, cached: true, engine: 'cache' };
    } catch { /* not cached */ }
    const started = Date.now();
    const result = await doConvert(inputPath, kind, outPath);
    if (result.ok) {
      log(`office converted (${result.engine}) in ${Date.now() - started}ms: ${inputPath} -> ${outPath}`);
      pruneCache();
      return { ok: true, path: outPath, cached: false, engine: result.engine };
    }
    return { ok: false, status: 500, code: 'convertFailed', error: result.error };
  });

  inflight.set(outPath, task);
  try {
    return await task;
  } finally {
    inflight.delete(outPath);
  }
}
