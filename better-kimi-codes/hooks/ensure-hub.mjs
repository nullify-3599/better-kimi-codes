// Kimi Code hook: record active session for usage-monitor / preview-plus and
// make sure the better-kimi-codes service is running.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KIMI_HOME = process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
const STATE_DIR = process.env.BETTER_KIMI_CODES_STATE || path.join(KIMI_HOME, 'better-kimi-codes');
const PORT = Number(process.env.BETTER_KIMI_CODES_PORT || 18930);
const HEALTH = `http://127.0.0.1:${PORT}/healthz`;
const USAGE_STATE = process.env.USAGE_MONITOR_STATE || path.join(KIMI_HOME, 'usage-monitor');
const PREVIEW_STATE = process.env.PREVIEW_PLUS_STATE || path.join(KIMI_HOME, 'preview-plus');
const CAPV_STATE = process.env.CAPABILITY_VIEWER_STATE || path.join(KIMI_HOME, 'capability-viewer');
const CUSTOM_ENV = !!(
  process.env.KIMI_CODE_HOME
  || process.env.BETTER_KIMI_CODES_PORT
  || process.env.BETTER_KIMI_CODES_STATE
  || process.env.USAGE_MONITOR_STATE
  || process.env.PREVIEW_PLUS_STATE
  || process.env.CAPABILITY_VIEWER_STATE
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let watchPidUsed = '';

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    try {
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (chunk) => { data += chunk; });
      process.stdin.on('end', () => resolve(data));
      process.stdin.on('error', () => resolve(data));
      setTimeout(() => resolve(data), 800).unref?.();
    } catch { resolve(''); }
  });
}

function note(message) {
  try {
    fs.mkdirSync(path.join(STATE_DIR, 'logs'), { recursive: true });
    fs.appendFileSync(path.join(STATE_DIR, 'logs', 'hook.log'), `[${new Date().toISOString()}] ${message}\n`);
  } catch { /* optional */ }
}

function recordActive(dir, payload) {
  if (!payload || typeof payload !== 'object') return;
  const id = String(payload.session_id || payload.sessionId || '');
  const cwd = String(payload.cwd || '');
  if (!id && !cwd) return;
  const file = path.join(dir, 'active.json');
  let data = { version: 1, sessions: {} };
  try {
    const cur = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (cur && typeof cur === 'object' && cur.sessions && typeof cur.sessions === 'object') data = cur;
  } catch { /* first run */ }
  const key = id || 'current';
  data.sessions[key] = { cwd, at: Date.now(), event: String(payload.hook_event_name || '') };
  const entries = Object.entries(data.sessions)
    .sort((a, b) => (Number(b[1] && b[1].at) || 0) - (Number(a[1] && a[1].at) || 0))
    .slice(0, 40);
  data.sessions = Object.fromEntries(entries);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
  } catch { /* optional */ }
}

async function alive() {
  try {
    const res = await fetch(HEALTH, { signal: AbortSignal.timeout(1000) });
    return res.ok;
  } catch { return false; }
}

function psQuote(value) {
  return String(value).replace(/'/g, "''");
}

function findKimiPid() {
  try {
    const ps = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${process.pid}"; $out = @(); while ($p) { $out += "$($p.ProcessId)|$($p.Name)"; if (-not $p.ParentProcessId) { break }; $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ParentProcessId)" }; $out -join ';'`;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      windowsHide: true,
      timeout: 8000,
      encoding: 'utf8',
    });
    for (const part of String(out).split(';')) {
      const [pid, name] = part.split('|');
      if (pid && name && /^Kimi\s*Code/i.test(name.trim())) return String(pid).trim();
    }
  } catch { /* optional */ }
  return '';
}

async function notifyWatch(kimiPid) {
  if (!kimiPid) return;
  try {
    const state = JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'state.json'), 'utf8'));
    if (!state || typeof state.token !== 'string') return;
    await fetch(`http://127.0.0.1:${PORT}/api/watch-pid`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${state.token}` },
      body: JSON.stringify({ pid: kimiPid }),
      signal: AbortSignal.timeout(1500),
    });
  } catch { /* optional */ }
}

async function launch(kimiPidHint) {
  const node = process.execPath;
  const server = path.join(PLUGIN_ROOT, 'server', 'server.mjs');
  const kimiPid = kimiPidHint || findKimiPid();
  watchPidUsed = kimiPid;
  const watchArgs = kimiPid ? ['--watch-pid', kimiPid] : [];
  const commandLine = `"${node}" "${server}" ${watchArgs.join(' ')}`.trim();
  if (process.platform === 'win32' && !CUSTOM_ENV) {
    try {
      const ps = `$startup = ([wmiclass]'Win32_ProcessStartup').CreateInstance(); $startup.ShowWindow = [uint16]0; $r = ([wmiclass]'Win32_Process').Create('${psQuote(commandLine)}', '${psQuote(PLUGIN_ROOT)}', $startup); Write-Output $r.ProcessId`;
      const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
        windowsHide: true,
        timeout: 20000,
      });
      if (String(stdout || '').trim() !== '') return 'wmi';
    } catch (error) {
      note(`wmi launch failed: ${error?.message ?? error}`);
    }
  }
  const child = spawn(node, [server, ...watchArgs], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    cwd: PLUGIN_ROOT,
    env: { ...process.env },
  });
  child.unref();
  return 'spawn';
}

try {
  const raw = await readStdin();
  let payload = {};
  try { payload = JSON.parse(raw); } catch { /* ignore */ }
  recordActive(USAGE_STATE, payload);
  recordActive(PREVIEW_STATE, payload);
  recordActive(CAPV_STATE, payload);
  const kimiPid = findKimiPid();
  if (!(await alive())) {
    const how = await launch(kimiPid);
    let up = false;
    for (let i = 0; i < 20; i += 1) {
      await sleep(500);
      if (await alive()) { up = true; break; }
    }
    note(`hub started via ${how}; healthy=${up}; watch=${watchPidUsed || 'none'}`);
  } else if (kimiPid) {
    await notifyWatch(kimiPid);
  }
} catch (error) {
  note(`hook error: ${error?.message ?? error}`);
}
process.exit(0);
