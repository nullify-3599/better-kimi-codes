import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
const STATE_DIR = process.env.USAGE_MONITOR_STATE || path.join(HOME, 'usage-monitor');
const PORT = Number(process.env.USAGE_MONITOR_PORT || 18932);
const HEALTH = `http://127.0.0.1:${PORT}/api/health`;
const CUSTOM_ENV = !!(process.env.KIMI_CODE_HOME || process.env.USAGE_MONITOR_PORT || process.env.USAGE_MONITOR_STATE);

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(data));
    setTimeout(() => resolve(data), 800).unref?.();
  });
}

function recordSession(payload) {
  const id = String(payload.session_id || '');
  if (!id) return;
  const file = path.join(STATE_DIR, 'active.json');
  let data = { version: 1, sessions: {} };
  try {
    const cur = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (cur && typeof cur === 'object' && cur.sessions) data = cur;
  } catch {}
  data.sessions[id] = {
    cwd: String(payload.cwd || ''),
    at: Date.now(),
    event: String(payload.hook_event_name || ''),
  };
  const entries = Object.entries(data.sessions)
    .sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0))
    .slice(0, 30);
  data.sessions = Object.fromEntries(entries);
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
  } catch {}
}

async function alive() {
  try {
    const res = await fetch(HEALTH, { signal: AbortSignal.timeout(600) });
    return res.ok;
  } catch {
    return false;
  }
}

function launch() {
  const node = process.execPath;
  const server = path.join(PLUGIN_ROOT, 'server', 'server.mjs');
  if (process.platform === 'win32' && !CUSTOM_ENV) {
    try {
      const q = (s) => String(s).replace(/'/g, "''");
      const commandLine = `"${node}" "${server}"`;
      const ps = `$startup = ([wmiclass]'Win32_ProcessStartup').CreateInstance(); $startup.ShowWindow = [uint16]0; $r = ([wmiclass]'Win32_Process').Create('${q(commandLine)}', '${q(PLUGIN_ROOT)}', $startup); Write-Output $r.ProcessId`;
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
        windowsHide: true,
        timeout: 8000,
        encoding: 'utf8',
      });
      if (String(out || '').trim() !== '') return;
    } catch {}
  }
  try {
    const child = spawn(node, [server], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      cwd: PLUGIN_ROOT,
      env: { ...process.env },
    });
    child.unref();
  } catch {}
}

try {
  const raw = await readStdin();
  let payload = {};
  try {
    payload = JSON.parse(raw);
  } catch {}
  if (payload && typeof payload === 'object') recordSession(payload);
  if (!(await alive())) launch();
} catch {}
process.exit(0);
