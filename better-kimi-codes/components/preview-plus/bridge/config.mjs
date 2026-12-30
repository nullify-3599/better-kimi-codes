import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const KIMI_HOME = process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
export const STATE_DIR = process.env.PREVIEW_PLUS_STATE || path.join(KIMI_HOME, 'preview-plus');
export const PORT = Number(process.env.PREVIEW_PLUS_PORT || 18933);
export const HOST = '127.0.0.1';
export const STATE_FILE = path.join(STATE_DIR, 'state.json');
export const LOG_FILE = path.join(STATE_DIR, 'logs', 'bridge.log');
export const PROJECTS_FILE = path.join(KIMI_HOME, 'projects.json');

export function ensureStateDir() {
  fs.mkdirSync(path.join(STATE_DIR, 'logs'), { recursive: true });
}

export function loadState() {
  ensureStateDir();
  let state = {};
  try { state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { state = {}; }
  if (typeof state.token !== 'string' || state.token.length < 20) {
    state.token = crypto.randomBytes(32).toString('base64url');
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
  if (process.env.PREVIEW_PLUS_QUIET !== '1') console.log(line);
}

function safeJson(value) {
  try { return JSON.stringify(value); } catch { return String(value); }
}
