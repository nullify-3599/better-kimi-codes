#!/usr/bin/env node
// Install / uninstall the Kimi Code desktop plugins in this repository.
//
//   node scripts/install.mjs                 install all three plugins
//   node scripts/install.mjs usage-monitor   install selected plugins
//   node scripts/install.mjs --app <dir>     specify the Kimi Code desktop dir
//   node scripts/install.mjs --skip-panel    only copy plugins / register them
//   node scripts/install.mjs --skip-deps     do not run npm install for workbuddy-links
//   node scripts/install.mjs --uninstall     remove panels, managed copies and registrations
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KIMI_HOME = process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
const PLUGINS_DIR = path.join(KIMI_HOME, 'plugins');
const MANAGED_DIR = path.join(PLUGINS_DIR, 'managed');
const INSTALLED_FILE = path.join(PLUGINS_DIR, 'installed.json');
const ALL_PLUGINS = ['usage-monitor', 'workbuddy-links', 'preview-plus'];

function parseArgs(argv) {
  const out = { plugins: [], app: '', uninstall: false, skipPanel: false, skipDeps: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--uninstall') out.uninstall = true;
    else if (a === '--skip-panel') out.skipPanel = true;
    else if (a === '--skip-deps') out.skipDeps = true;
    else if (a === '--app' && argv[i + 1]) out.app = argv[++i];
    else if (a === '--help' || a === '-h') out.help = true;
    else if (!a.startsWith('-')) out.plugins.push(a);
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

function runPanelScript(plugin, targetDir, args, app) {
  const script = path.join(targetDir, 'scripts', 'install-panel.mjs');
  if (!fs.existsSync(script)) return true;
  const fullArgs = [script, ...args];
  if (app) fullArgs.push('--app', app);
  const r = spawnSync(process.execPath, fullArgs, { stdio: 'inherit', env: process.env });
  return r.status === 0;
}

function ensureDeps(plugin, targetDir, skipDeps) {
  if (plugin !== 'workbuddy-links') return true;
  const required = ['dsh-connect-trae', 'dsh-connect-workbuddy'];
  const missing = required.filter((name) => !fs.existsSync(path.join(targetDir, 'node_modules', name, 'package.json')));
  if (missing.length === 0) return true;
  if (skipDeps) {
    console.log('  [跳过依赖安装] workbuddy-links 缺少依赖，稍后请在插件目录执行 npm install --omit=dev');
    return false;
  }
  if (!nodeVersionOk(22, 19, 24)) {
    console.log(`  [警告] workbuddy-links 需要 Node.js 22.19+ 或 24+，当前为 ${process.versions.node}`);
  }
  console.log('  [依赖] 正在 workbuddy-links 目录执行 npm install --omit=dev ...');
  const r = spawnSync('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], {
    cwd: targetDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (r.status !== 0) {
    console.log('  [警告] npm install 失败，请手动在 workbuddy-links 目录执行 npm install --omit=dev');
    return false;
  }
  return true;
}

function copyPlugin(plugin, targetDir) {
  const src = path.join(REPO_ROOT, plugin);
  fs.mkdirSync(targetDir, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    if (name === 'node_modules') continue;
    fs.cpSync(path.join(src, name), path.join(targetDir, name), { recursive: true, force: true });
  }
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log('用法: node scripts/install.mjs [插件...] [--app <Kimi Code 客户端目录>] [--skip-panel] [--skip-deps] [--uninstall]');
  console.log(`可用插件: ${ALL_PLUGINS.join(', ')}`);
  process.exit(0);
}
const plugins = args.plugins.length ? args.plugins : ALL_PLUGINS;
for (const p of plugins) {
  if (!ALL_PLUGINS.includes(p)) {
    console.error(`未知插件: ${p}（可用: ${ALL_PLUGINS.join(', ')}）`);
    process.exit(1);
  }
}

console.log(`Kimi Code 数据目录: ${KIMI_HOME}`);
console.log(`插件目录: ${MANAGED_DIR}`);

let failed = false;

if (args.uninstall) {
  const data = readInstalled();
  for (const plugin of plugins) {
    const targetDir = path.join(MANAGED_DIR, plugin);
    if (!args.skipPanel && fs.existsSync(targetDir)) runPanelScript(plugin, targetDir, ['--uninstall'], args.app);
    try {
      fs.rmSync(targetDir, { recursive: true, force: true });
      console.log(`- 已移除 ${plugin}`);
    } catch (error) {
      console.log(`- 移除 ${plugin} 失败（桥可能仍在运行，请关闭 Kimi Code 后重试）: ${error?.message ?? error}`);
      failed = true;
    }
    data.plugins = data.plugins.filter((x) => x && x.id !== plugin);
  }
  writeInstalled(data);
  console.log('完成。在 Kimi Code 中按 Ctrl+R（macOS Cmd+R）重载后生效。');
  process.exit(failed ? 1 : 0);
}

const data = readInstalled();
for (const plugin of plugins) {
  const srcDir = path.join(REPO_ROOT, plugin);
  if (!fs.existsSync(path.join(srcDir, 'kimi.plugin.json'))) {
    console.log(`- 跳过 ${plugin}: 源码目录缺少 kimi.plugin.json`);
    failed = true;
    continue;
  }
  const targetDir = path.join(MANAGED_DIR, plugin);
  copyPlugin(plugin, targetDir);
  console.log(`- 已复制 ${plugin} -> ${targetDir}`);

  const now = new Date().toISOString();
  const root = toPosix(targetDir);
  const existing = data.plugins.find((x) => x && x.id === plugin);
  if (existing) {
    existing.root = root;
    existing.source = 'local-path';
    existing.origin = 'custom';
    existing.enabled = true;
    existing.updatedAt = now;
    existing.originalSource = toPosix(srcDir);
  } else {
    data.plugins.push({
      id: plugin,
      root,
      source: 'local-path',
      origin: 'custom',
      enabled: true,
      installedAt: now,
      updatedAt: now,
      originalSource: toPosix(srcDir),
    });
  }

  if (!ensureDeps(plugin, targetDir, args.skipDeps)) failed = true;

  if (!args.skipPanel) {
    if (!runPanelScript(plugin, targetDir, [], args.app)) {
      console.log(`  [警告] ${plugin} 面板注入失败（可用 --app <客户端目录> 或设置 KIMI_CODE_DESKTOP_DIST 后重试）`);
      failed = true;
    }
  }
}
writeInstalled(data);

console.log('');
console.log('完成。请在 Kimi Code 桌面端按 Ctrl+R（macOS Cmd+R）重载：');
console.log('  - 左侧侧栏底部：用量监控面板；会话窗口上方：本会话统计条');
console.log('  - 右侧：WorkBuddy / Trae 停靠面板（可折叠为右缘把手）');
console.log('  - 会话内点击文件路径：调用 Kimi Code 原生预览（Office 文件自动转 PDF）');
process.exit(failed ? 1 : 0);
