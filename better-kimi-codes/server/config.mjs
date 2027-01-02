// Shared paths, state and logging for better-kimi-codes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const KIMI_HOME = process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
export const STATE_DIR = process.env.BETTER_KIMI_CODES_STATE || path.join(KIMI_HOME, 'better-kimi-codes');
export const PORT = Number(process.env.BETTER_KIMI_CODES_PORT || 18930);
export const HOST = '127.0.0.1';
export const STATE_FILE = path.join(STATE_DIR, 'state.json');
export const LOG_FILE = path.join(STATE_DIR, 'logs', 'hub.log');
export const REPO = 'nullify-3599/better-kimi-codes';
export const BRANCH = 'main';
export const REPO_URL = `https://github.com/${REPO}`;
const ORIGIN_VERSION_URL = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/version.json`;
const ORIGIN_ZIP_URL = `https://codeload.github.com/${REPO}/zip/refs/heads/${BRANCH}`;
const GH_MIRROR = `${String(process.env.BETTER_KIMI_CODES_MIRROR || 'https://gh-proxy.com/').replace(/\/+$/, '')}/`;
// Default to a GitHub mirror first, then fall back to the GitHub origin.
export const VERSION_URLS = [
  process.env.BETTER_KIMI_CODES_VERSION_URL,
  `${GH_MIRROR}${ORIGIN_VERSION_URL}`,
  ORIGIN_VERSION_URL,
].filter(Boolean);
export const ZIP_URLS = [
  process.env.BETTER_KIMI_CODES_ZIP_URL,
  `${GH_MIRROR}https://github.com/${REPO}/archive/refs/heads/${BRANCH}.zip`,
  ORIGIN_ZIP_URL,
].filter(Boolean);

export const COMPONENTS = [
  {
    id: 'usage-monitor',
    name: '用量监控',
    port: 18932,
    healthPath: '/api/health',
    entry: 'components/usage-monitor/server/server.mjs',
  },
  {
    id: 'workbuddy-links',
    name: '平台聚合',
    port: 18931,
    healthPath: '/healthz',
    entry: 'components/workbuddy-links/bridge/server.mjs',
  },
  {
    id: 'preview-plus',
    name: '增强预览',
    port: 18933,
    healthPath: '/healthz',
    entry: 'components/preview-plus/bridge/server.mjs',
  }
];

export function ensureStateDir() {
  fs.mkdirSync(path.join(STATE_DIR, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(STATE_DIR, 'backups'), { recursive: true });
  fs.mkdirSync(path.join(STATE_DIR, 'update'), { recursive: true });
}

export function loadState() {
  ensureStateDir();
  let state = {};
  try { state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { state = {}; }
  if (typeof state.token !== 'string' || state.token.length < 20) {
    state.token = crypto.randomBytes(32).toString('base64url');
  }
  if (typeof state.components !== 'object' || state.components === null) state.components = {};
  const known = new Set(COMPONENTS.map((comp) => comp.id));
  for (const id of Object.keys(state.components)) {
    if (!known.has(id)) delete state.components[id];
  }
  for (const comp of COMPONENTS) {
    const rec = state.components[comp.id];
    if (!rec || typeof rec !== 'object') state.components[comp.id] = { enabled: true };
    else if (typeof rec.enabled !== 'boolean') rec.enabled = true;
  }
  if (typeof state.createdAt !== 'string') state.createdAt = new Date().toISOString();
  saveState(state);
  return state;
}

export function saveState(state) {
  ensureStateDir();
  const tmp = `${STATE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, STATE_FILE);
}

export function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.map((a) => (typeof a === 'string' ? a : safeJson(a))).join(' ')}`;
  try {
    ensureStateDir();
    fs.appendFileSync(LOG_FILE, `${line}\n`);
  } catch {}
  if (process.env.BETTER_KIMI_CODES_QUIET !== '1') console.log(line);
}

function safeJson(value) {
  try { return JSON.stringify(value); } catch { return String(value); }
}

export function hostOfRequest(req) {
  return String(req.headers.host || '').toLowerCase();
}

export function isAllowedHost(host) {
  if (!host) return false;
  const allowed = [`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`];
  return allowed.includes(host);
}
