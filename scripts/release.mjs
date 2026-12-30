#!/usr/bin/env node
// Bump versions, update changelog, commit, tag and push a release.
//
//   node scripts/release.mjs patch -m "fix: ..."
//   node scripts/release.mjs minor --component usage-monitor=patch -m "feat: ..."
//   node scripts/release.mjs major --no-push
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION_FILE = path.join(REPO_ROOT, 'version.json');
const HUB_MANIFEST = path.join(REPO_ROOT, 'better-kimi-codes', 'kimi.plugin.json');
const CHANGELOG = path.join(REPO_ROOT, 'CHANGELOG.md');
const LEVELS = ['patch', 'minor', 'major'];
const COMPONENT_IDS = ['usage-monitor', 'workbuddy-links', 'preview-plus', 'capability-viewer'];

function parseArgs(argv) {
  const out = { level: '', components: [], message: '', noPush: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (LEVELS.includes(a) && !out.level) out.level = a;
    else if (a === '--component' && argv[i + 1]) {
      const [id, level] = String(argv[++i]).split('=');
      out.components.push({ id, level: level || out.level });
    } else if (a === '-m' && argv[i + 1]) out.message = argv[++i];
    else if (a === '--no-push') out.noPush = true;
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

function bump(version, level) {
  const parts = String(version || '0.0.0').replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
  while (parts.length < 3) parts.push(0);
  if (level === 'major') return `${parts[0] + 1}.0.0`;
  if (level === 'minor') return `${parts[0]}.${parts[1] + 1}.0`;
  return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}

function git(args, options = {}) {
  const r = spawnSync('git', args, { cwd: REPO_ROOT, stdio: 'inherit', ...options });
  return r.status === 0;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.level) {
  console.log('用法: node scripts/release.mjs <patch|minor|major> [--component <id>=<patch|minor|major>]... [-m "说明"] [--no-push]');
  console.log(`可用组件: ${COMPONENT_IDS.join(', ')}`);
  process.exit(args.help ? 0 : 1);
}

for (const item of args.components) {
  if (!COMPONENT_IDS.includes(item.id)) {
    console.error(`未知组件: ${item.id}（可用: ${COMPONENT_IDS.join(', ')}）`);
    process.exit(1);
  }
  if (!LEVELS.includes(item.level)) {
    console.error(`未知版本级别: ${item.level}（可用: ${LEVELS.join(', ')}）`);
    process.exit(1);
  }
}

const doc = JSON.parse(fs.readFileSync(VERSION_FILE, 'utf8'));
const prevVersion = doc.version;
const nextVersion = bump(prevVersion, args.level);
doc.version = nextVersion;
doc.components = doc.components || {};

const changedComponents = [];
for (const item of args.components) {
  const before = doc.components[item.id] || '1.0.0';
  const after = bump(before, item.level);
  doc.components[item.id] = after;
  changedComponents.push(`${item.id} ${before} -> ${after}`);
  const manifestPath = path.join(REPO_ROOT, 'better-kimi-codes', 'components', item.id, 'kimi.plugin.json');
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.version = after;
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
}

fs.writeFileSync(VERSION_FILE, `${JSON.stringify(doc, null, 2)}\n`);

if (fs.existsSync(HUB_MANIFEST)) {
  const manifest = JSON.parse(fs.readFileSync(HUB_MANIFEST, 'utf8'));
  manifest.version = nextVersion;
  fs.writeFileSync(HUB_MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
}

const date = new Date().toISOString().slice(0, 10);
const message = args.message || `chore(release): v${nextVersion}`;
const lines = [
  `## v${nextVersion} (${date})`,
  '',
  `- ${message}`,
  ...changedComponents.map((line) => `- 组件版本：${line}`),
  '',
];
let changelog = '';
try { changelog = fs.readFileSync(CHANGELOG, 'utf8'); } catch { changelog = '# Changelog\n\n'; }
const firstSection = changelog.indexOf('## ');
const header = firstSection >= 0 ? changelog.slice(0, firstSection) : `${changelog.trimEnd()}\n\n`;
const rest = firstSection >= 0 ? changelog.slice(firstSection) : '';
fs.writeFileSync(CHANGELOG, `${header}${lines.join('\n')}${rest}`);

console.log(`版本：v${prevVersion} -> v${nextVersion}`);
for (const line of changedComponents) console.log(`组件：${line}`);

if (!git(['add', '-A'])) process.exit(1);
if (!git(['commit', '-m', message])) process.exit(1);
if (!git(['tag', `v${nextVersion}`])) process.exit(1);
console.log(`已创建提交与标签 v${nextVersion}`);

if (!args.noPush) {
  if (!git(['push'])) {
    console.error('推送分支失败；请检查网络或代理后执行 git push');
    process.exit(1);
  }
  if (!git(['push', 'origin', `v${nextVersion}`])) {
    console.error(`推送标签失败；请执行 git push origin v${nextVersion}`);
    process.exit(1);
  }
  console.log(`已推送分支与标签 v${nextVersion}，客户端「检查更新」现在可以看到新版本。`);
} else {
  console.log('已跳过推送（--no-push）。稍后执行 git push && git push --tags。');
}
