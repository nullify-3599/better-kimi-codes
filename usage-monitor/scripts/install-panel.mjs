import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, '..');
const PANEL_SRC = path.join(PLUGIN_ROOT, 'panel');
const MARK = /\s*<script[^>]*\/umon\/loader\.js[^>]*><\/script>\r?\n?/g;

function defaultDistDir() {
  const env = process.env.KIMI_CODE_DESKTOP_DIST;
  if (env) return env;
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, 'Programs', 'Kimi Code', 'resources', 'desktop-dist');
  }
  if (process.platform === 'darwin') return '/Applications/Kimi Code.app/Contents/Resources/desktop-dist';
  const home = process.env.HOME || '';
  const candidates = [
    '/opt/Kimi Code/resources/desktop-dist',
    '/usr/lib/kimi-code/resources/desktop-dist',
    '/usr/share/kimi-code/resources/desktop-dist',
    home ? path.join(home, '.local', 'share', 'kimi-code', 'resources', 'desktop-dist') : '',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'index.html'))) return c;
  }
  return '';
}

function parseArgs(argv) {
  const out = { uninstall: false, app: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--uninstall') out.uninstall = true;
    else if (a === '--app' && argv[i + 1]) out.app = argv[i += 1];
  }
  return out;
}

function resolveDist(app) {
  const dir = app || defaultDistDir();
  if (!dir) throw new Error('无法确定 Kimi Code 桌面端目录，请用 --app <目录> 指定');
  const base = path.resolve(dir);
  for (const c of [base, path.join(base, 'resources', 'desktop-dist'), path.join(base, 'Contents', 'Resources', 'desktop-dist')]) {
    if (fs.existsSync(path.join(c, 'index.html'))) return c;
  }
  throw new Error(`未找到 index.html：${base}`);
}

const args = parseArgs(process.argv.slice(2));
const dist = resolveDist(args.app);
const indexFile = path.join(dist, 'index.html');
const backupFile = path.join(dist, 'index.html.bak-umon');
const targetDir = path.join(dist, 'umon');

let html = fs.readFileSync(indexFile, 'utf8');

if (args.uninstall) {
  fs.writeFileSync(indexFile, html.replace(MARK, ''));
  fs.rmSync(targetDir, { recursive: true, force: true });
  if (fs.existsSync(backupFile)) fs.rmSync(backupFile, { force: true });
  console.log(`已卸载侧栏面板：移除 ${indexFile} 的注入行并删除 ${targetDir}`);
  console.log('在 Kimi Code 桌面端按 Ctrl+R（macOS Cmd+R）重载后生效。');
  process.exit(0);
}

if (!html.includes('</head>')) throw new Error('index.html 缺少 </head>');
if (!fs.existsSync(backupFile)) fs.copyFileSync(indexFile, backupFile);

fs.rmSync(targetDir, { recursive: true, force: true });
fs.mkdirSync(targetDir, { recursive: true });
const hash = crypto.createHash('sha256');
for (const f of ['loader.js', 'panel.js', 'panel.css']) {
  const buf = fs.readFileSync(path.join(PANEL_SRC, f));
  hash.update(buf);
  fs.writeFileSync(path.join(targetDir, f), buf);
}
const v = hash.digest('hex').slice(0, 8);

html = html.replace(MARK, '');
html = html.replace('</head>', `    <script src="/umon/loader.js?v=${v}"></script>\n  </head>`);
fs.writeFileSync(indexFile, html);

console.log(`已注入左侧侧栏面板：${targetDir}（v=${v}）`);
console.log(`已更新 ${indexFile}`);
console.log('在 Kimi Code 桌面端按 Ctrl+R（macOS Cmd+R）重载后，侧栏底部会出现「用量监控」面板。');
