#!/usr/bin/env node
// Install / uninstall the unified better-kimi-codes and its bundled components.
//
//   node scripts/install.mjs                 install better-kimi-codes
//   node scripts/install.mjs --app <dir>     specify the Kimi Code desktop dir
//   node scripts/install.mjs --skip-panel    only copy plugin / register it
//   node scripts/install.mjs --skip-deps     do not run npm install
//   node scripts/install.mjs --no-start      do not start the hub service
//   node scripts/install.mjs --uninstall     remove panels, managed copy and registration
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KIMI_HOME = process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
const PLUGINS_DIR = path.join(KIMI_HOME, 'plugins');
const MANAGED_DIR = path.join(PLUGINS_DIR, 'managed');
const INSTALLED_FILE = path.join(PLUGINS_DIR, 'installed.json');
const PLUGIN_ID = 'better-kimi-codes';
const LEGACY_IDS = ['usage-monitor', 'workbuddy-links', 'preview-plus', 'plugin-hub'];
const HUB_PORT = Number(process.env.BETTER_KIMI_CODES_PORT || 18930);
const HEALTH_URLS = [
  `http://127.0.0.1:${HUB_PORT}/healthz`,
  'http://127.0.0.1:18931/healthz',
  'http://127.0.0.1:18932/api/health',
  'http://127.0.0.1:18933/healthz',
];

function parseArgs(argv) {
  const out = { app: '', uninstall: false, skipPanel: false, skipDeps: false, noStart: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--uninstall') out.uninstall = true;
    else if (a === '--skip-panel') out.skipPanel = true;
    else if (a === '--skip-deps') out.skipDeps = true;
    else if (a === '--no-start') out.noStart = true;
    else if (a === '--app' && argv[i + 1]) out.app = argv[++i];
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

function readInstalled() {
  try {
    const data = JSON.parse(fs.readFileSync(INSTALLED_FILE, 'utf8'));
    if (data && Array.isArray(data.plugins)) return data;
  } catch { /* first install */ }
  return { version: 1, plugins: [] };
}

function writeInstalled(data) {
  fs.mkdirSync(PLUGINS_DIR, { recursive: true });
  const tmp = `${INSTALLED_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, INSTALLED_FILE);
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function nodeVersionOk(minMajor, minMinor, minAltMajor) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major > minMajor) return true;
  if (major === minMajor && minor >= minMinor) return true;
  return typeof minAltMajor === 'number' && major >= minAltMajor;
}

function killPid(pid) {
  if (!pid || pid === process.pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 8000 });
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch { /* already gone */ }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function stopServices() {
  const pids = new Set();
  for (const url of HEALTH_URLS) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(800), cache: 'no-store' });
      if (!res.ok) continue;
      const data = await res.json();
      if (data && Number.isInteger(data.pid) && data.pid > 0) pids.add(data.pid);
    } catch { /* not running */ }
  }
  for (const pid of pids) killPid(pid);
  if (pids.size) {
    await sleep(600);
    console.log(`- 已停止运行中的服务：${Array.from(pids).join(', ')}`);
  }
}

function findKimiCodePid() {
  try {
    // Prefer the Electron main process (no --type= switch) so the hub watches
    // the real Kimi Code process rather than a transient renderer/gpu helper.
    const ps = "Get-CimInstance Win32_Process -Filter \"Name='Kimi Code.exe'\" | Where-Object { $_.CommandLine -notmatch '--type=' } | Select-Object -First 1 -ExpandProperty ProcessId";
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      windowsHide: true,
      timeout: 6000,
      encoding: 'utf8',
    });
    const pid = Number(String(out || '').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : 0;
  } catch {
    return 0;
  }
}

async function waitHub() {
  for (let i = 0; i < 25; i += 1) {
    try {
      const res = await fetch(HEALTH_URLS[0], { signal: AbortSignal.timeout(800), cache: 'no-store' });
      if (res.ok) return true;
    } catch { /* wait */ }
    await sleep(300);
  }
  return false;
}

async function waitComponents(timeoutMs = 25000) {
  const targets = HEALTH_URLS.slice(1);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let allOk = true;
    for (const url of targets) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(800), cache: 'no-store' });
        if (!res.ok) allOk = false;
      } catch { allOk = false; }
    }
    if (allOk) return true;
    await sleep(400);
  }
  return false;
}

async function startHub(targetDir) {
  const server = path.join(targetDir, 'server', 'server.mjs');
  if (!fs.existsSync(server)) return false;
  try {
    const res = await fetch(HEALTH_URLS[0], { signal: AbortSignal.timeout(800) });
    if (res.ok) return true;
  } catch { /* not running */ }
  const kimiPid = process.platform === 'win32' ? findKimiCodePid() : 0;
  const watchArgs = kimiPid > 0 ? ['--watch-pid', String(kimiPid)] : [];
  const customEnv = !!(process.env.KIMI_CODE_HOME || process.env.BETTER_KIMI_CODES_PORT || process.env.BETTER_KIMI_CODES_STATE);
  let up = false;
  if (process.platform === 'win32' && !customEnv) {
    try {
      const q = (s) => String(s).replace(/'/g, "''");
      const commandLine = `"${process.execPath}" "${server}" ${watchArgs.join(' ')}`.trim();
      const ps = `$startup = ([wmiclass]'Win32_ProcessStartup').CreateInstance(); $startup.ShowWindow = [uint16]0; $r = ([wmiclass]'Win32_Process').Create('${q(commandLine)}', '${q(targetDir)}', $startup); Write-Output $r.ProcessId`;
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
        windowsHide: true,
        timeout: 20000,
        encoding: 'utf8',
      });
      if (String(out || '').trim() !== '') up = await waitHub();
    } catch { /* fall back to spawn */ }
  }
  if (!up) {
    const child = spawn(process.execPath, [server, ...watchArgs], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      cwd: targetDir,
      env: { ...process.env },
    });
    child.unref();
    up = await waitHub();
  }
  if (up) await waitComponents();
  return up;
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
    if (!s) { fs.rmSync(dpath, { recursive: true, force: true }); continue; }
    if (s.isDirectory() !== ent.isDirectory()) fs.rmSync(dpath, { recursive: true, force: true });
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

function ensureDeps(targetDir, skipDeps) {
  const wbDir = path.join(targetDir, 'components', 'workbuddy-links');
  const pkgFile = path.join(wbDir, 'package.json');
  let stamp = '';
  try { stamp = crypto.createHash('sha256').update(fs.readFileSync(pkgFile)).digest('hex'); } catch { stamp = ''; }
  const stampFile = path.join(wbDir, 'node_modules', '.kcph-deps-stamp');
  const required = ['dsh-connect-trae', 'dsh-connect-workbuddy'];
  const missing = required.filter((name) => !fs.existsSync(path.join(wbDir, 'node_modules', name, 'package.json')));
  let sameStamp = false;
  try { sameStamp = !!stamp && fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8').trim() === stamp; } catch { sameStamp = false; }
  if (missing.length === 0 && sameStamp) return true;
  if (skipDeps) {
    console.log('  [跳过依赖安装] workbuddy-links 缺少依赖，稍后请在组件目录执行 npm install --omit=dev');
    return false;
  }
  if (!nodeVersionOk(22, 19, 24)) {
    console.log(`  [警告] workbuddy-links 需要 Node.js 22.19+ 或 24+，当前为 ${process.versions.node}`);
  }
  console.log('  [依赖] 正在 better-kimi-codes/components/workbuddy-links 执行 npm install --omit=dev ...');
  const runOnce = (extra) => spawnSync(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['install', '--omit=dev', '--no-audit', '--no-fund', ...extra],
    { cwd: wbDir, stdio: 'inherit', shell: process.platform === 'win32' },
  );
  let r = runOnce([]);
  if (r.status !== 0) {
    console.log('  [依赖] 首次安装失败，尝试 --legacy-peer-deps ...');
    r = runOnce(['--legacy-peer-deps']);
  }
  if (r.status !== 0) {
    console.log('  [警告] npm install 失败，请手动在 better-kimi-codes/components/workbuddy-links 目录执行 npm install --omit=dev');
    return false;
  }
  try { fs.writeFileSync(stampFile, stamp); } catch { /* optional */ }
  return true;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log('用法: node scripts/install.mjs [--app <Kimi Code 客户端目录>] [--skip-panel] [--skip-deps] [--no-start] [--uninstall]');
  process.exit(0);
}

console.log(`Kimi Code 数据目录: ${KIMI_HOME}`);
console.log(`插件目录: ${MANAGED_DIR}`);

let failed = false;
const data = readInstalled();

if (args.uninstall) {
  await stopServices();
  const targetDir = path.join(MANAGED_DIR, PLUGIN_ID);
  const panelScript = path.join(targetDir, 'scripts', 'install-panel.mjs');
  if (!args.skipPanel && fs.existsSync(panelScript)) {
    const panelArgs = [panelScript, '--uninstall'];
    if (args.app) panelArgs.push('--app', args.app);
    spawnSync(process.execPath, panelArgs, { stdio: 'inherit', env: process.env });
  }
  for (const id of [PLUGIN_ID, ...LEGACY_IDS]) {
    const dir = path.join(MANAGED_DIR, id);
    try {
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      console.log(`- 移除 ${id} 失败（相关服务可能仍在运行，请关闭 Kimi Code 后重试）: ${error?.message ?? error}`);
      failed = true;
    }
  }
  data.plugins = data.plugins.filter((x) => x && x.id !== PLUGIN_ID && !LEGACY_IDS.includes(x.id));
  writeInstalled(data);
  console.log('完成。在 Kimi Code 中按 Ctrl+R 重载后生效。');
  process.exit(failed ? 1 : 0);
}

const srcDir = path.join(REPO_ROOT, PLUGIN_ID);
if (!fs.existsSync(path.join(srcDir, 'kimi.plugin.json'))) {
  console.error(`缺少 ${PLUGIN_ID}/kimi.plugin.json`);
  process.exit(1);
}

await stopServices();

for (const id of LEGACY_IDS) {
  const dir = path.join(MANAGED_DIR, id);
  if (fs.existsSync(dir)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* optional */ }
  }
}

const targetDir = path.join(MANAGED_DIR, PLUGIN_ID);
syncTree(srcDir, targetDir);
if (fs.existsSync(path.join(REPO_ROOT, 'version.json'))) {
  fs.copyFileSync(path.join(REPO_ROOT, 'version.json'), path.join(targetDir, 'version.json'));
}
console.log(`- 已复制 ${PLUGIN_ID} -> ${targetDir}`);

if (!ensureDeps(targetDir, args.skipDeps)) failed = true;

const now = new Date().toISOString();
const root = toPosix(targetDir);
data.plugins = data.plugins.filter((x) => x && x.id !== PLUGIN_ID && !LEGACY_IDS.includes(x.id));
const existing = data.plugins.find((x) => x && x.id === PLUGIN_ID);
if (existing) {
  existing.root = root;
  existing.source = 'local-path';
  existing.origin = 'custom';
  existing.enabled = true;
  existing.updatedAt = now;
  existing.originalSource = toPosix(srcDir);
} else {
  data.plugins.push({
    id: PLUGIN_ID,
    root,
    source: 'local-path',
    origin: 'custom',
    enabled: true,
    installedAt: now,
    updatedAt: now,
    originalSource: toPosix(srcDir),
  });
}
writeInstalled(data);

if (!args.skipPanel) {
  const panelScript = path.join(targetDir, 'scripts', 'install-panel.mjs');
  const panelArgs = [panelScript];
  if (args.app) panelArgs.push('--app', args.app);
  const r = spawnSync(process.execPath, panelArgs, { stdio: 'inherit', env: process.env });
  if (r.status !== 0) {
    console.log('  [警告] 面板注入失败（可用 --app <客户端目录> 或设置 KIMI_CODE_DESKTOP_DIST 后重试）');
    failed = true;
  }
}

if (!args.noStart && !args.skipPanel) {
  const up = await startHub(targetDir);
  console.log(up ? `- 管理服务已启动：http://127.0.0.1:${HUB_PORT}` : `- 管理服务未启动，将在打开会话时由 hook 自动拉起`);
}

console.log('');
console.log('完成。请在 Kimi Code 桌面端按 Ctrl+R 重载：');
console.log('  - 会话顶部工具栏「better-kimi-codes」图标按钮：打开统一控制面板');
console.log('  - 左侧侧栏底部：用量监控；右侧：平台聚合停靠面板；会话内点击文件路径：原生预览');
process.exit(failed ? 1 : 0);
