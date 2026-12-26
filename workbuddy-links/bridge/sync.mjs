// Build / write the `# >>> workbuddy-links` block of ~/.kimi-code/config.toml.
//
// Shared by the bridge (after a catalog refresh) and by the CLI helper
// `sync-models.mjs`. The model `display_name` carries the catalog's
// consumption multiplier so the Kimi Code model picker can distinguish free
// models (0 -> "免费") from paid ones.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PROVIDERS = [
  { id: 'workbuddy-cn', label: 'WorkBuddy 国内' },
  { id: 'workbuddy-global', label: 'WorkBuddy 国际' },
  { id: 'trae-cn', label: 'Trae 国内' },
];

const ALLOWED_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const q = (s) => JSON.stringify(String(s));
const arr = (a) => '[' + a.map((v) => JSON.stringify(v)).join(', ') + ']';

export function kimiHome() {
  return process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
}

export function configFile() {
  return path.join(kimiHome(), 'config.toml');
}

export function multiplierLabel(model) {
  const value = model?.creditMultiplier;
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  if (value === 0) return '免费';
  return `${Number(value.toFixed(2))}×`;
}

export function displayNameOf(model) {
  const label = multiplierLabel(model);
  const name = model.name || model.id;
  return label ? `${name} · ${label}` : name;
}

export function buildConfigBlock({ modelsByProvider, token, baseUrl = 'http://127.0.0.1:18931' }) {
  const lines = ['# >>> workbuddy-links (managed by ~/.kimi-code/plugins/managed/workbuddy-links)'];
  for (const p of PROVIDERS) {
    const models = modelsByProvider[p.id] || [];
    lines.push('', `[providers.${q(p.id)}]`, 'type = "openai"', `base_url = "${baseUrl}/${p.id}/v1"`, `api_key = ${q(token)}`, `display_name = ${q(p.label)}`);
    for (const m of models) {
      const caps = ['tool_use'];
      const hasReasoning = m.reasoning !== undefined || m.reasoningSupported === true;
      if (hasReasoning) caps.push('thinking');
      if (m.supportsImages === true) caps.push('image_in');
      const efforts = (m.reasoning?.supportedEfforts || m.reasoning?.supported || []).filter((e) => ALLOWED_EFFORTS.includes(e));
      let def = m.reasoning?.defaultEffort;
      if (efforts.length && !efforts.includes(def)) def = efforts[Math.floor(efforts.length / 2)];
      lines.push('', `[models.${q(p.id + '/' + m.id)}]`, `provider = ${q(p.id)}`, `model = ${q(m.id)}`, `max_context_size = ${Math.max(1, Math.round(m.contextWindow || 200000))}`, `capabilities = ${arr(caps)}`, `display_name = ${q(displayNameOf(m))}`);
      if (efforts.length) lines.push(`support_efforts = ${arr(efforts)}`, `default_effort = ${q(def)}`);
    }
  }
  lines.push('', '# <<< workbuddy-links');
  return lines.join('\n') + '\n';
}

/** Write the block into config.toml only when it changed. Returns true when written. */
export function writeConfigBlock(block, file = configFile()) {
  const startMark = '# >>> workbuddy-links';
  const endMark = '# <<< workbuddy-links';
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { text = ''; }
  const start = text.indexOf(startMark);
  const end = text.indexOf(endMark);
  let next;
  if (start >= 0 && end > start) {
    next = text.slice(0, start) + block + text.slice(end + endMark.length).replace(/^\n*/, '\n');
  } else {
    next = text.replace(/\s*$/, '\n') + '\n' + block;
  }
  if (next === text) return false;
  fs.writeFileSync(file, next);
  return true;
}
