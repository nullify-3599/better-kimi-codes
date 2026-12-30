// GitHub update checker and installer launcher for better-kimi-codes.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  PLUGIN_ROOT, STATE_DIR, VERSION_URLS, ZIP_URLS, REPO, REPO_URL, log,
} from './config.mjs';

const execFileAsync = promisify(execFile);

export function readVersionDoc() {
  const candidates = [
    path.join(PLUGIN_ROOT, 'version.json'),
    path.join(PLUGIN_ROOT, '..', 'version.json'),
  ];
  for (const file of candidates) {
    try {
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (doc && typeof doc.version === 'string') return doc;
    } catch { /* try next */ }
  }
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'kimi.plugin.json'), 'utf8'));
    if (manifest && typeof manifest.version === 'string') return { version: manifest.version, components: {} };
  } catch { /* ignore */ }
  return { version: '0.0.0', components: {} };
}

export function readUpdateResult() {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'update-result.json'), 'utf8'));
    if (doc && typeof doc === 'object') return doc;
  } catch { /* ignore */ }
  return null;
}

function parseVer(value) {
  return String(value || '').replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
}

export function compareSemver(a, b) {
  const pa = parseVer(a);
  const pb = parseVer(b);
  for (let i = 0; i < 3; i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

export async function checkForUpdate() {
  const local = readVersionDoc();
  const failures = [];
  let latestDoc = null;
  for (const url of VERSION_URLS) {
    try {
      const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
        headers: { 'user-agent': 'better-kimi-codes' },
      });
      if (!res.ok) { failures.push(`HTTP ${res.status}`); continue; }
      const doc = await res.json();
      if (doc && typeof doc.version === 'string' && doc.version) { latestDoc = doc; break; }
      failures.push('version.json 格式无效');
    } catch (error) {
      failures.push(String(error?.message ?? error).slice(0, 80));
    }
  }
  if (!latestDoc) throw new Error(`无法获取版本信息（镜像与原站均失败：${failures.join('；') || '网络不可用'}）`);
  const latest = String(latestDoc.version);
  return {
    ok: true,
    current: local.version,
    latest,
    hasUpdate: compareSemver(latest, local.version) > 0,
    components: latestDoc.components || {},
    repo: REPO,
    repoUrl: REPO_URL,
    checkedAt: Date.now(),
  };
}

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    if (ent.name === 'node_modules') continue;
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyTree(s, d);
    else if (ent.isFile()) fs.copyFileSync(s, d);
  }
}

async function extractZip(zip, dest) {
  fs.mkdirSync(dest, { recursive: true });
  if (process.platform === 'win32') {
    try {
      await execFileAsync('tar', ['-xf', zip, '-C', dest], { windowsHide: true, timeout: 120000 });
      return;
    } catch { /* fall back to PowerShell */ }
    const q = (s) => String(s).replace(/'/g, "''");
    const ps = `Expand-Archive -LiteralPath '${q(zip)}' -DestinationPath '${q(dest)}' -Force`;
    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      windowsHide: true,
      timeout: 180000,
    });
    return;
  }
  await execFileAsync('unzip', ['-o', '-q', zip, '-d', dest], { timeout: 120000 });
}

function findRepoRoot(extractDir) {
  if (fs.existsSync(path.join(extractDir, 'better-kimi-codes', 'kimi.plugin.json'))) return extractDir;
  for (const ent of fs.readdirSync(extractDir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const candidate = path.join(extractDir, ent.name);
    if (fs.existsSync(path.join(candidate, 'better-kimi-codes', 'kimi.plugin.json'))) return candidate;
  }
  return '';
}

export function createUpdater({ getComponentPids, getKimiPid }) {
  let state = { state: 'idle', message: '', at: Date.now() };
  let busy = false;

  const setState = (next, message) => {
    state = { state: next, message: message || '', at: Date.now() };
  };

  function installInfo() {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'install.json'), 'utf8'));
      if (doc && typeof doc === 'object') return doc;
    } catch { /* ignore */ }
    return {};
  }

  async function runApply() {
    const check = await checkForUpdate();
    if (!check.hasUpdate) throw new Error('当前已是最新版本');
    const latest = check.latest;
    setState('downloading', `正在下载 v${latest}…`);
    log(`update: downloading v${latest}`);
    let zipBuffer = null;
    for (const url of ZIP_URLS) {
      try {
        const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(120000),
          headers: { 'user-agent': 'better-kimi-codes' },
        });
        if (!res.ok) {
          log(`update: source failed (HTTP ${res.status}): ${url}`);
          continue;
        }
        zipBuffer = Buffer.from(await res.arrayBuffer());
        log(`update: downloaded ${zipBuffer.length} bytes from ${url}`);
        break;
      } catch (error) {
        log(`update: source error: ${url} (${String(error?.message ?? error).slice(0, 120)})`);
      }
    }
    if (!zipBuffer) throw new Error('下载失败（镜像与原站均失败）');
    const zipPath = path.join(STATE_DIR, 'update', 'repo.zip');
    fs.mkdirSync(path.dirname(zipPath), { recursive: true });
    fs.writeFileSync(zipPath, zipBuffer);

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const extractDir = path.join(STATE_DIR, 'update', `extract-${stamp}`);
    for (const ent of fs.readdirSync(path.join(STATE_DIR, 'update'), { withFileTypes: true })) {
      if (ent.isDirectory() && ent.name.startsWith('extract-') && ent.name !== `extract-${stamp}`) {
        try { fs.rmSync(path.join(STATE_DIR, 'update', ent.name), { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
    setState('applying', '正在解压更新包…');
    await extractZip(zipPath, extractDir);
    const repoRoot = findRepoRoot(extractDir);
    if (!repoRoot) throw new Error('更新包结构不正确（缺少 better-kimi-codes/kimi.plugin.json）');
    let newVersion = '';
    try {
      newVersion = String(JSON.parse(fs.readFileSync(path.join(repoRoot, 'version.json'), 'utf8')).version || '');
    } catch { /* ignore */ }
    if (!newVersion) throw new Error('更新包缺少 version.json');
    if (compareSemver(newVersion, latest) < 0) throw new Error(`更新包版本 v${newVersion} 低于远端 v${latest}`);
    const hubSource = path.join(repoRoot, 'better-kimi-codes');
    if (!fs.existsSync(path.join(hubSource, 'scripts', 'install-panel.mjs'))) {
      throw new Error('更新包缺少 better-kimi-codes/scripts/install-panel.mjs');
    }

    const backupDir = path.join(STATE_DIR, 'backups', stamp);
    copyTree(PLUGIN_ROOT, backupDir);
    const applySrc = path.join(PLUGIN_ROOT, 'scripts', 'apply-update.mjs');
    if (!fs.existsSync(applySrc)) throw new Error('缺少更新应用脚本 scripts/apply-update.mjs');
    const applyScript = path.join(STATE_DIR, 'update', 'apply-update.mjs');
    fs.copyFileSync(applySrc, applyScript);

    const pids = await getComponentPids();
    const info = installInfo();
    const args = [
      applyScript,
      '--source', hubSource,
      '--target', PLUGIN_ROOT,
      '--state-dir', STATE_DIR,
      '--hub-pid', String(process.pid),
      '--kimi-pid', String((typeof getKimiPid === 'function' ? getKimiPid() : 0) || 0),
      '--component-pids', pids.join(','),
      '--backup-dir', backupDir,
      '--dist', typeof info.dist === 'string' ? info.dist : '',
      '--version', newVersion,
    ];
    setState('applying', `正在应用 v${newVersion}…`);
    log(`update: spawning apply script for v${newVersion}`);
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      cwd: STATE_DIR,
      env: { ...process.env },
    });
    child.on('error', (error) => {
      busy = false;
      setState('error', `启动更新脚本失败：${error?.message ?? error}`);
    });
    child.unref();
  }

  async function startUpdate() {
    if (busy) throw new Error('更新正在进行中');
    busy = true;
    setState('checking', '正在检查更新…');
    runApply().catch((error) => {
      busy = false;
      const message = String(error?.message ?? error);
      log(`update failed: ${message}`);
      setState('error', message);
    });
    return { ok: true, started: true };
  }

  function getState() {
    return { ...state, lastResult: readUpdateResult() };
  }

  return { getState, checkForUpdate, startUpdate };
}
