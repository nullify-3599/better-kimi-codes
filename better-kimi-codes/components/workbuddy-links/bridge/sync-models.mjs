// CLI: regenerate the workbuddy-links block in ~/.kimi-code/config.toml from
// the bridge's current model catalogs (including the consumption multiplier
// in each model's display_name).
//
//   node bridge/sync-models.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROVIDERS, buildConfigBlock, writeConfigBlock } from './sync.mjs';

const KIMI_HOME = process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
const STATE_DIR = process.env.WORKBUDDY_LINKS_STATE || path.join(KIMI_HOME, 'workbuddy-links');
const PORT = Number(process.env.WORKBUDDY_LINKS_PORT || 18931);
const BASE = `http://127.0.0.1:${PORT}`;

const state = JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'state.json'), 'utf8'));
const token = state.token;
const modelsByProvider = {};
for (const p of PROVIDERS) {
  const res = await fetch(`${BASE}/api/models?provider=${p.id}`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`models for ${p.id}: HTTP ${res.status}`);
  const data = await res.json();
  const disabled = new Set(data.disabled || []);
  modelsByProvider[p.id] = (data.models || []).filter((m) => !disabled.has(m.id));
  console.log(`${p.id}: ${modelsByProvider[p.id].length} models (disabled ${disabled.size})`);
}
const wrote = writeConfigBlock(buildConfigBlock({ modelsByProvider, token, baseUrl: BASE }));
console.log(wrote ? 'config.toml updated' : 'config.toml unchanged');
