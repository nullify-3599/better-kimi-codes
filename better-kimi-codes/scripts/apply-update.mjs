#!/usr/bin/env node
// Standalone update applier for better-kimi-codes. Copied to the state directory and
// spawned detached before the running hub is terminated, so it can replace the
// managed plugin files safely.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';

function parseArgs(argv) {
  const out = {
    source: '', target: '', stateDir: '', hubPid: 0, kimiPid: 0,
    componentPids: [], backupDir: '', dist: '', version: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[i += 1] || '';
    if (a === '--source') out.source = next();
    else if (a === '--target') out.target = next();
    else if (a === '--state-dir') out.stateDir = next();
    else if (a === '--hub-pid') out.hubPid = Number(next()) || 0;
    else if (a === '--kimi-pid') out.kimiPid = Number(next()) || 0;
    else if (a === '--component-pids') out.componentPids = next().split(',').map((x) => Number(x) || 0).filter(Boolean);
    else if (a === '--backup-dir') out.backupDir = next();
    else if (a === '--dist') out.dist = next();
    else if (a === '--version') out.version = next();
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const LOG = path.join(args.stateDir, 'logs', 'update.log');
const RESULT = path.join(args.stateDir, 'update-result.json');

function log(message) {
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${message}\n`);
  } catch { /* ignore */ }
}

function writeResult(doc) {
  try {
    fs.mkdirSync(path.dirname(RESULT), { recursive: true });
    fs.writeFileSync(RESULT, JSON.stringify(doc, null, 2));
  } catch { /* ignore */ }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function killPid(pid) {
  if (!pid || pid === process.pid) return;
  try {
    process.kill(pid);
  } catch (error) {
    if (error && error.code === 'ESRCH') return;
    try {
      if (process.platform === 'win32') {
        execFileSync('taskkill', ['/PID', String(pid), '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
      }
    } catch { /* ignore */ }
  }
}

const HEALTH_URLS = [
  'http://127.0.0.1:18930/healthz',
  'http://127.0.0.1:18931/healthz',
  'http://127.0.0.1:18932/api/health',
  'http://127.0.0.1:18933/healthz',
];

async function aliveUrl() {
  for (const url of HEALTH_URLS) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(500), cache: 'no-store' });
      if (res.ok) {
        let pid = 0;
        try { pid = Number((await res.json()).pid) || 0; } catch { /* ignore */ }
        return { url, pid };
      }
    } catch { /* not running */ }
  }
  return null;
}

async function waitDown() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const hit = await aliveUrl();
    if (!hit) return true;
    if (hit.pid) killPid(hit.pid);
    await sleep(400);
  }
  return !(await aliveUrl());
}

function syncTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  const srcEntries = new Map(
    fs.readdirSync(src, { withFileTypes: true })
      .filter((ent) => ent.name !== 'node_modules')
      .map((ent) => [ent.name, ent]),
  );
  for (const ent of fs.readdirSync(dst, { withFileTypes: true })) {
    if (ent.name === 'node_modules') continue;
    const s = srcEntries.get(ent.name);
    const dpath = path.join(dst, ent.name);
    if (!s) {
      fs.rmSync(dpath, { recursive: true, force: true });
      continue;
    }
    if (s.isDirectory() !== ent.isDirectory()) {
      fs.rmSync(dpath, { recursive: true, force: true });
    }
  }
  for (const [name, ent] of srcEntries) {
    const s = path.join(src, name);
    const d = path.join(dst, name);
    if (ent.isDirectory()) syncTree(s, d);
    else if (ent.isFile()) {
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(s, d);
    }
  }
}

function runNpmInstall(componentDir) {
  if (!fs.existsSync(path.join(componentDir, 'package.json'))) return true;
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const runOnce = (extra) => spawnSync(
    npm,
    ['install', '--omit=dev', '--no-audit', '--no-fund', ...extra],
    {
      cwd: componentDir,
      stdio: 'ignore',
      windowsHide: true,
      shell: process.platform === 'win32',
      timeout: 300000,
    },
  );
  let r = runOnce([]);
  if (r.status !== 0) {
    log('npm install failed, retrying with --legacy-peer-deps');
    r = runOnce(['--legacy-peer-deps']);
  }
  return r.status === 0;
}

function runInstallPanel(target, dist) {
  const script = path.join(target, 'scripts', 'install-panel.mjs');
  if (!fs.existsSync(script)) return false;
  const a = [script];
  if (dist && fs.existsSync(path.join(dist, 'index.html'))) a.push('--app', dist);
  const r = spawnSync(process.execPath, a, { cwd: target, stdio: 'ignore', windowsHide: true, timeout: 120000 });
  return r.status === 0;
}

function startHub(target, kimiPid) {
  const server = path.join(target, 'server', 'server.mjs');
  if (!fs.existsSync(server)) return false;
  const watchArgs = kimiPid > 0 ? ['--watch-pid', String(kimiPid)] : [];
  const commandLine = `"${process.execPath}" "${server}" ${watchArgs.join(' ')}`.trim();
  const q = (s) => String(s).replace(/'/g, "''");
  const customEnv = !!(process.env.KIMI_CODE_HOME || process.env.BETTER_KIMI_CODES_PORT || process.env.BETTER_KIMI_CODES_STATE);
  if (process.platform === 'win32' && !customEnv) {
    try {
      const ps = `$startup = ([wmiclass]'Win32_ProcessStartup').CreateInstance(); $startup.ShowWindow = [uint16]0; $r = ([wmiclass]'Win32_Process').Create('${q(commandLine)}', '${q(target)}', $startup); Write-Output $r.ProcessId`;
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
        windowsHide: true,
        timeout: 20000,
        encoding: 'utf8',
      });
      if (String(out || '').trim() !== '') return true;
    } catch (error) {
      log(`wmi start failed: ${error?.message ?? error}`);
    }
  }
  const child = spawn(process.execPath, [server, ...watchArgs], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    cwd: target,
    env: { ...process.env },
  });
  child.unref();
  return true;
}

async function main() {
  log(`apply start version=${args.version} source=${args.source} target=${args.target}`);
  let replaced = false;
  try {
    if (!fs.existsSync(path.join(args.source, 'kimi.plugin.json'))) {
      throw new Error('更新包缺少 better-kimi-codes/kimi.plugin.json');
    }
    for (const pid of args.componentPids) killPid(pid);
    killPid(args.hubPid);
    const down = await waitDown();
    log(`services down=${down}`);

    syncTree(args.source, args.target);
    const versionFile = path.join(path.dirname(args.source), 'version.json');
    if (fs.existsSync(versionFile)) fs.copyFileSync(versionFile, path.join(args.target, 'version.json'));
    replaced = true;

    const wbDir = path.join(args.target, 'components', 'workbuddy-links');
    const oldPkg = args.backupDir
      ? path.join(args.backupDir, 'components', 'workbuddy-links', 'package.json')
      : '';
    let needInstall = !fs.existsSync(path.join(wbDir, 'node_modules', 'dsh-connect-trae', 'package.json'));
    if (!needInstall && oldPkg && fs.existsSync(oldPkg) && fs.existsSync(path.join(wbDir, 'package.json'))) {
      if (fs.readFileSync(oldPkg, 'utf8') !== fs.readFileSync(path.join(wbDir, 'package.json'), 'utf8')) needInstall = true;
    }
    if (needInstall) {
      log('running npm install for workbuddy-links');
      const ok = runNpmInstall(wbDir);
      log(`npm install ok=${ok}`);
    }

    const panelOk = runInstallPanel(args.target, args.dist);
    log(`install-panel ok=${panelOk}`);
    startHub(args.target, args.kimiPid);
    writeResult({ ok: true, version: args.version, at: Date.now() });
    log('apply done');
  } catch (error) {
    const message = String(error?.message ?? error);
    log(`apply failed: ${error?.stack ?? message}`);
    if (replaced && args.backupDir && fs.existsSync(args.backupDir)) {
      try {
        syncTree(args.backupDir, args.target);
        runInstallPanel(args.target, args.dist);
        log('rolled back to backup');
      } catch (rollbackError) {
        log(`rollback failed: ${rollbackError?.message ?? rollbackError}`);
      }
    }
    try { startHub(args.target, args.kimiPid); } catch { /* ignore */ }
    writeResult({ ok: false, error: message, at: Date.now() });
    process.exitCode = 1;
  }
}

main().catch((error) => {
  log(`fatal: ${error?.stack ?? error}`);
  writeResult({ ok: false, error: String(error?.message ?? error), at: Date.now() });
  process.exitCode = 1;
});
