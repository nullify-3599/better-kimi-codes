// Kimi Code SessionStart hook: make sure the local bridge is running.
//
// Launches the bridge through WMI so it is NOT a child of whoever runs this
// hook: a harness that executes hooks inside a Windows Job Object would kill
// a plain `spawn(detached)` bridge when the job closes. Falls back to a
// detached spawn when WMI is unavailable.
//
// Never blocks the session: on any failure it just exits 0 and leaves the
// bridge to be started manually from the management page / README.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KIMI_HOME = process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
const STATE_DIR = process.env.WORKBUDDY_LINKS_STATE || path.join(KIMI_HOME, 'workbuddy-links');
const PORT = Number(process.env.WORKBUDDY_LINKS_PORT || 18931);
const HEALTH = `http://127.0.0.1:${PORT}/healthz`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let watchPidUsed = '';

function note(message) {
  try {
    fs.mkdirSync(path.join(STATE_DIR, 'logs'), { recursive: true });
    fs.appendFileSync(path.join(STATE_DIR, 'logs', 'hook.log'), `[${new Date().toISOString()}] ${message}\n`);
  } catch {}
}

async function alive() {
  try {
    const res = await fetch(HEALTH, { signal: AbortSignal.timeout(1200) });
    return res.ok;
  } catch {
    return false;
  }
}

function psQuote(value) {
  return String(value).replace(/'/g, "''");
}

// Walk this hook's ancestor chain and return the Kimi Code main process id, so
// the bridge can exit when Kimi Code closes. Empty string when the hook was
// run by something else (e.g. a terminal).
function findKimiPid() {
  try {
    const ps = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${process.pid}"; $out = @(); while ($p) { $out += "$($p.ProcessId)|$($p.Name)"; if (-not $p.ParentProcessId) { break }; $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ParentProcessId)" }; $out -join ';'`;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 8000, encoding: 'utf8' });
    for (const part of String(out).split(';')) {
      const [pid, name] = part.split('|');
      if (pid && name && /^Kimi\s*Code/i.test(name.trim())) return String(pid).trim();
    }
  } catch {}
  return '';
}

async function launch() {
  const node = process.execPath;
  const server = path.join(PLUGIN_ROOT, 'bridge', 'server.mjs');
  const kimiPid = findKimiPid();
  watchPidUsed = kimiPid;
  const watchArgs = kimiPid ? ['--watch-pid', kimiPid] : [];
  const commandLine = `"${node}" "${server}" ${watchArgs.join(' ')}`.trim();
  const customEnv = !!(process.env.KIMI_CODE_HOME || process.env.WORKBUDDY_LINKS_PORT || process.env.WORKBUDDY_LINKS_STATE);
  if (process.platform === 'win32' && !customEnv) {
    try {
      const ps = `$startup = ([wmiclass]'Win32_ProcessStartup').CreateInstance(); $startup.ShowWindow = [uint16]0; $r = ([wmiclass]'Win32_Process').Create('${psQuote(commandLine)}', '${psQuote(PLUGIN_ROOT)}', $startup); Write-Output $r.ProcessId`;
      const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 20000 });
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
  if (!(await alive())) {
    const how = await launch();
    let up = false;
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      if (await alive()) { up = true; break; }
    }
    note(`bridge started via ${how}; healthy=${up}; watch=${watchPidUsed || 'none'}`);
  }
} catch (error) {
  note(`hook error: ${error?.message ?? error}`);
}
process.exit(0);
