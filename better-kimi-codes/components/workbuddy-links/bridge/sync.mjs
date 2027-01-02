// Build / write the `# >>> workbuddy-links` block of ~/.kimi-code/config.toml.
//
// Shared by the bridge (after a catalog refresh) and by the CLI helper
// `sync-models.mjs`. The model `display_name` carries the catalog's
// consumption multiplier so the Kimi Code model picker can distinguish free
// models (0 -> "FREE") from paid ones.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PLATFORMS = [
  { id: 'workbuddy', label: 'WorkBuddy', channels: ['workbuddy-cn', 'workbuddy-global'] },
  { id: 'trae', label: 'Trae', channels: ['trae-cn'] },
  { id: 'opencode', label: 'OpenCode', channels: ['opencode', 'opencode-go'] },
  { id: 'amd', label: 'AMD Token Factory', channels: ['amd'] },
  { id: 'image', label: '生图', channels: ['image'] },
];

export const PROVIDERS = [
  { id: 'workbuddy-cn', label: 'WorkBuddy 国内' },
  { id: 'workbuddy-global', label: 'WorkBuddy 国际' },
  { id: 'trae-cn', label: 'Trae 国内' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'opencode-go', label: 'OpenCode Go' },
  { id: 'amd', label: 'AMD Token Factory' },
];

const OPENCODE_IDS = new Set(['opencode', 'opencode-go', 'amd']);

const ALLOWED_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// Trae CN 的 agent-v3 网关对单次请求的顶层 user_input / query 有约 128 KiB
// 字节上限，超限时桥只把尾部预览放进这些字段（完整文本仍在
// render_context.variables.user_input，见 trae.mjs）。默认关闭扩展上下文时
// 把上下文压到 120K token，让 Kimi Code 提前压缩；逐模型打开后放宽到
// 950K token（模型 Max 档上限 1M，留出余量）。
const TRAE_CN_SAFE_CONTEXT = 120000;
const TRAE_CN_EXTENDED_CONTEXT = 950000;
const q = (s) => JSON.stringify(String(s));
const arr = (a) => '[' + a.map((v) => JSON.stringify(v)).join(', ') + ']';

export function kimiHome() {
  return process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
}

export function configFile() {
  return path.join(kimiHome(), 'config.toml');
}

export function multiplierLabel(model, providerId) {
  const value = model?.creditMultiplier;
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  if (value === 0) return 'FREE';
  if (providerId && OPENCODE_IDS.has(providerId)) return '';
  return `${value.toFixed(2)}×`;
}

export function displayNameOf(model, providerId) {
  const label = multiplierLabel(model, providerId);
  const name = model.name || model.id;
  return label ? `${name} · ${label}` : name;
}

export function buildConfigBlock({ modelsByProvider, token, baseUrl = 'http://127.0.0.1:18931' }) {
  const lines = ['# >>> workbuddy-links (managed by ~/.kimi-code/plugins/managed/better-kimi-codes/components/workbuddy-links)'];
  for (const p of PROVIDERS) {
    const models = modelsByProvider[p.id] || [];
    lines.push('', `[providers.${q(p.id)}]`, 'type = "openai"', `base_url = "${baseUrl}/${p.id}/v1"`, `api_key = ${q(token)}`, `display_name = ${q(p.label)}`);
    for (const m of models) {
      const caps = ['tool_use'];
      const hasReasoning = m.reasoning !== undefined || m.reasoningSupported === true;
      if (hasReasoning) {
        caps.push('thinking');
        // Trae CN 的模型都至少有一个思考档位，没有可用的关闭值；OpenCode 渠道
        // 里没有 none 档的模型同样无法关闭思考。声明 always_thinking 让 Kimi
        // Code 不显示无效的 Off 选项。
        if (p.id === 'trae-cn') caps.push('always_thinking');
        else if (OPENCODE_IDS.has(p.id) && (m.reasoning?.supportedEfforts || []).length && !m.reasoning?.offEffort) caps.push('always_thinking');
      }
      if (m.supportsImages === true) caps.push('image_in');
      const efforts = (m.reasoning?.supportedEfforts || m.reasoning?.supported || []).filter((e) => ALLOWED_EFFORTS.includes(e));
      let def = m.reasoning?.defaultEffort;
      if (efforts.length && !efforts.includes(def)) def = efforts.includes('medium') ? 'medium' : efforts[Math.floor(efforts.length / 2)];
      const declared = Math.max(1, Math.round(m.contextWindow || 200000));
      let maxContext = declared;
      if (p.id === 'trae-cn') {
        if (m.extendedContext === true) {
          const maxWindow = Math.max(declared, Math.round(Number(m.maxContextWindow) || 0));
          maxContext = Math.min(maxWindow, TRAE_CN_EXTENDED_CONTEXT);
        } else {
          maxContext = Math.min(declared, TRAE_CN_SAFE_CONTEXT);
        }
      }
      if (p.id.startsWith('workbuddy')) {
        const budget = Math.round(Number(m.contextBudget) || 0);
        if (budget > 0) maxContext = Math.min(declared, budget);
      }
      lines.push('', `[models.${q(p.id + '/' + m.id)}]`, `provider = ${q(p.id)}`, `model = ${q(m.id)}`, `max_context_size = ${maxContext}`, `capabilities = ${arr(caps)}`, `display_name = ${q(displayNameOf(m, p.id))}`);
      if (efforts.length) {
        lines.push(`support_efforts = ${arr(efforts)}`, `default_effort = ${q(def)}`);
        if (m.reasoning?.offEffort) lines.push(`off_effort = ${q(m.reasoning.offEffort)}`);
      }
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
