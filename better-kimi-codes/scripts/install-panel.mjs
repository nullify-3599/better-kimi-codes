import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, '..');
const PANEL_SRC = path.join(PLUGIN_ROOT, 'panel');
const KIMI_HOME = process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
const HUB_STATE_DIR = process.env.BETTER_KIMI_CODES_STATE || path.join(KIMI_HOME, 'better-kimi-codes');

const COMPONENTS = [
  {
    id: 'usage-monitor',
    prefix: 'umon',
    dir: 'usage-monitor',
    files: ['loader.js', 'panel.js', 'panel.css'],
  },
  {
    id: 'workbuddy-links',
    prefix: 'wkbl',
    dir: 'workbuddy-links',
    files: ['loader.js', 'panel.js', 'panel.css', 'overlay-helper.js'],
    overlay: true,
  },
  {
    id: 'preview-plus',
    prefix: 'pvpp',
    dir: 'preview-plus',
    files: ['loader.js', 'panel.js', 'panel.css'],
  },
];
// 已移除组件的注入目录，安装 / 卸载时一并清理。
const LEGACY_PREFIXES = ['capv'];

const MARKS = [
  /\s*<script[^>]*>window\.__kcphComponents\s*=\s*\{[\s\S]*?\};?\s*<\/script>\r?\n?/g,
  /\s*<script[^>]*\/kcph\/components\.js[^>]*><\/script>\r?\n?/g,
  /\s*<script[^>]*\/kcph\/loader\.js[^>]*><\/script>\r?\n?/g,
  /\s*<script[^>]*\/umon\/loader\.js[^>]*><\/script>\r?\n?/g,
  /\s*<script[^>]*\/wkbl\/loader\.js[^>]*><\/script>\r?\n?/g,
  /\s*<script[^>]*\/pvpp\/loader\.js[^>]*><\/script>\r?\n?/g,
  /\s*<script[^>]*\/capv\/loader\.js[^>]*><\/script>\r?\n?/g,
];
const OVERLAY_MARK = /\s*<script[^>]*\/wkbl\/overlay-helper\.js[^>]*><\/script>\r?\n?/g;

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

function stripMarks(html) {
  let out = html;
  for (const mark of MARKS) out = out.replace(mark, '');
  return out;
}

const args = parseArgs(process.argv.slice(2));
const dist = resolveDist(args.app);
const indexFile = path.join(dist, 'index.html');
const overlayFile = path.join(dist, 'browser-overlay.html');
const hubTarget = path.join(dist, 'kcph');

let html = fs.readFileSync(indexFile, 'utf8');

if (args.uninstall) {
  fs.writeFileSync(indexFile, stripMarks(html));
  for (const comp of COMPONENTS) fs.rmSync(path.join(dist, comp.prefix), { recursive: true, force: true });
  for (const prefix of LEGACY_PREFIXES) fs.rmSync(path.join(dist, prefix), { recursive: true, force: true });
  fs.rmSync(hubTarget, { recursive: true, force: true });
  if (fs.existsSync(overlayFile)) {
    const ohtml = fs.readFileSync(overlayFile, 'utf8');
    fs.writeFileSync(overlayFile, ohtml.replace(OVERLAY_MARK, ''));
  }
  for (const bak of ['index.html.bak-umon', 'index.html.bak-wkbl', 'index.html.bak-pvpp', 'index.html.bak-kcph', 'browser-overlay.html.bak-wkbl', 'browser-overlay.html.bak-kcph']) {
    const f = path.join(dist, bak);
    if (fs.existsSync(f)) fs.rmSync(f, { force: true });
  }
  console.log(`已卸载 better-kimi-codes 面板：移除 ${indexFile} 的注入行并删除 ${hubTarget} 及各组件面板目录`);
  console.log('在 Kimi Code 桌面端按 Ctrl+R 重载后生效。');
  process.exit(0);
}

if (!html.includes('</head>')) throw new Error('index.html 缺少 </head>');

const backupFile = path.join(dist, 'index.html.bak-kcph');
if (!fs.existsSync(backupFile)) fs.copyFileSync(indexFile, backupFile);

fs.rmSync(hubTarget, { recursive: true, force: true });
for (const prefix of LEGACY_PREFIXES) fs.rmSync(path.join(dist, prefix), { recursive: true, force: true });
fs.mkdirSync(hubTarget, { recursive: true });
const hash = crypto.createHash('sha256');

for (const f of ['loader.js', 'panel.js', 'panel.css']) {
  const buf = fs.readFileSync(path.join(PANEL_SRC, f));
  hash.update(buf);
  fs.writeFileSync(path.join(hubTarget, f), buf);
}

const componentMap = {};
for (const comp of COMPONENTS) {
  const srcDir = path.join(PLUGIN_ROOT, 'components', comp.dir, 'panel');
  const dstDir = path.join(dist, comp.prefix);
  fs.rmSync(dstDir, { recursive: true, force: true });
  fs.mkdirSync(dstDir, { recursive: true });
  for (const f of comp.files) {
    const buf = fs.readFileSync(path.join(srcDir, f));
    hash.update(buf);
    fs.writeFileSync(path.join(dstDir, f), buf);
  }
  componentMap[comp.id] = `/${comp.prefix}/loader.js`;
}

const v = hash.digest('hex').slice(0, 8);
for (const comp of COMPONENTS) componentMap[comp.id] = `${componentMap[comp.id]}?v=${v}`;
fs.writeFileSync(path.join(hubTarget, 'components.js'), `window.__kcphComponents=${JSON.stringify(componentMap)};\n`);

html = stripMarks(html);
const injection =
  `    <script src="/kcph/components.js?v=${v}"></script>\n` +
  `    <script src="/kcph/loader.js?v=${v}"></script>\n  </head>`;
html = html.replace('</head>', injection);
fs.writeFileSync(indexFile, html);

if (fs.existsSync(overlayFile)) {
  let ohtml = fs.readFileSync(overlayFile, 'utf8');
  ohtml = ohtml.replace(OVERLAY_MARK, '');
  if (ohtml.includes('</body>')) {
    const bak = path.join(dist, 'browser-overlay.html.bak-kcph');
    if (!fs.existsSync(bak)) fs.copyFileSync(overlayFile, bak);
    ohtml = ohtml.replace('</body>', `\n  <script src="/wkbl/overlay-helper.js?v=${v}"></script>\n  </body>`);
    fs.writeFileSync(overlayFile, ohtml);
    console.log(`已更新 ${overlayFile}`);
  }
}

console.log(`已注入 better-kimi-codes 面板：${hubTarget}（v=${v}）`);
console.log(`已更新 ${indexFile}`);
try {
  fs.mkdirSync(HUB_STATE_DIR, { recursive: true });
  fs.writeFileSync(path.join(HUB_STATE_DIR, 'install.json'), JSON.stringify({ dist, at: new Date().toISOString() }, null, 2));
} catch { /* optional */ }
console.log('在 Kimi Code 桌面端按 Ctrl+R 重载后，会话顶部工具栏会出现「better-kimi-codes」图标按钮。');
