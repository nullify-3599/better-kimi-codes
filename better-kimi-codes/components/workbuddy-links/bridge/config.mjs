// Shared paths, state and logging for the workbuddy-links bridge.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const KIMI_HOME = process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
export const STATE_DIR = process.env.WORKBUDDY_LINKS_STATE || path.join(KIMI_HOME, 'workbuddy-links');
export const PORT = Number(process.env.WORKBUDDY_LINKS_PORT || 18931);
export const HOST = '127.0.0.1';
export const STATE_FILE = path.join(STATE_DIR, 'state.json');
export const LOG_FILE = path.join(STATE_DIR, 'logs', 'bridge.log');
export const BACKUP_DIR = path.join(STATE_DIR, 'backups');

export function ensureStateDir() {
  fs.mkdirSync(path.join(STATE_DIR, 'logs'), { recursive: true });
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  for (const dir of [
    path.join(STATE_DIR, 'credentials', 'workbuddy', 'cn'),
    path.join(STATE_DIR, 'credentials', 'workbuddy', 'global'),
    path.join(STATE_DIR, 'credentials', 'trae'),
  ]) fs.mkdirSync(dir, { recursive: true });
}

export function loadState() {
  ensureStateDir();
  let state = {};
  try { state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { state = {}; }
  if (typeof state.token !== 'string' || state.token.length < 20) {
    state.token = crypto.randomBytes(32).toString('base64url');
  }
  if (typeof state.selected !== 'object' || state.selected === null) state.selected = {};
  if (typeof state.disabledModels !== 'object' || state.disabledModels === null) state.disabledModels = {};
  if (typeof state.extendedContext !== 'object' || state.extendedContext === null) state.extendedContext = {};
  for (const [providerId, ids] of Object.entries(state.extendedContext)) {
    if (!Array.isArray(ids)) delete state.extendedContext[providerId];
  }
  if (typeof state.contextBudgets !== 'object' || state.contextBudgets === null || Array.isArray(state.contextBudgets)) state.contextBudgets = {};
  for (const [providerId, bucket] of Object.entries(state.contextBudgets)) {
    if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) { delete state.contextBudgets[providerId]; continue; }
    for (const [modelId, value] of Object.entries(bucket)) {
      if (!Number.isFinite(Number(value)) || Number(value) <= 0) delete bucket[modelId];
    }
    if (Object.keys(bucket).length === 0) delete state.contextBudgets[providerId];
  }
  if (typeof state.freeQuota !== 'object' || state.freeQuota === null) state.freeQuota = {};
  // Legacy shape was provider -> model -> entry (no account). Those readings
  // cannot be attributed to an account, so drop them instead of mislabelling.
  for (const [providerId, bucket] of Object.entries(state.freeQuota)) {
    if (!bucket || typeof bucket !== 'object') { state.freeQuota[providerId] = {}; continue; }
    for (const value of Object.values(bucket)) {
      if (value && typeof value === 'object' && typeof value.percent === 'number') {
        state.freeQuota[providerId] = {};
        break;
      }
    }
  }
  if (typeof state.imageDefaults !== 'object' || state.imageDefaults === null || Array.isArray(state.imageDefaults)) state.imageDefaults = {};
  for (const key of ['generate', 'edit']) {
    if (typeof state.imageDefaults[key] !== 'string') state.imageDefaults[key] = '';
  }
  if (typeof state.sessions !== 'object' || state.sessions === null) state.sessions = {};
  if (typeof state.pendingAccounts !== 'object' || state.pendingAccounts === null) state.pendingAccounts = { accounts: {}, at: 0 };
  if (typeof state.checkin !== 'object' || state.checkin === null) {
    state.checkin = { date: '', results: {}, attempts: {}, retryAt: {}, startedAt: 0, finishedAt: 0, lastRunDate: '' };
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
  const line = `[${new Date().toISOString()}] ${args.map((a) => typeof a === 'string' ? a : safeJson(a)).join(' ')}`;
  try {
    ensureStateDir();
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch {}
  // keep the console useful when started manually
  if (process.env.WORKBUDDY_LINKS_QUIET !== '1') console.log(line);
}

function safeJson(v) {
  try { return JSON.stringify(v); } catch { return String(v); }
}

export function atomicWriteFile(file, data, options = {}) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, data, options);
  fs.renameSync(tmp, file);
}

export function backupFile(file, label = '') {
  try {
    if (!fs.existsSync(file)) return undefined;
    ensureStateDir();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = path.join(BACKUP_DIR, `${label || path.basename(file)}-${stamp}`);
    fs.copyFileSync(file, dest);
    return dest;
  } catch { return undefined; }
}

export function hostOfRequest(req) {
  return String(req.headers.host || '').toLowerCase();
}

export function isAllowedHost(host) {
  if (!host) return false;
  const allowed = [`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`];
  return allowed.includes(host);
}
