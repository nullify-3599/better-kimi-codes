// CLI status helper used by the /workbuddy-links command.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const KIMI_HOME = process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
const STATE_DIR = process.env.WORKBUDDY_LINKS_STATE || path.join(KIMI_HOME, 'workbuddy-links');
const PORT = Number(process.env.WORKBUDDY_LINKS_PORT || 18931);
const BASE = `http://127.0.0.1:${PORT}`;

function fmt(ms) {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

try {
  const state = JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'state.json'), 'utf8'));
  const health = await fetch(`${BASE}/healthz`, { signal: AbortSignal.timeout(2000) });
  if (!health.ok) throw new Error(`HTTP ${health.status}`);
  const res = await fetch(`${BASE}/api/status`, { headers: { authorization: `Bearer ${state.token}` }, signal: AbortSignal.timeout(5000) });
  const data = await res.json();
  console.log('平台聚合');
  for (const [id, p] of Object.entries(data.providers || {})) {
    const accounts = p.accounts || [];
    const current = accounts.find((a) => a.selected);
    console.log(`- ${id}: ${accounts.length} 个账号${current ? `（当前: ${current.name}）` : ''}，模型 ${p.catalog?.models ?? 0} 个${p.catalog?.error ? `，目录错误: ${p.catalog.error}` : ''}`);
    for (const a of accounts) {
      const expired = a.expiresAtMs && a.expiresAtMs < Date.now();
      console.log(`    ${a.selected ? '*' : ' '} ${a.name} · 到期 ${fmt(a.expiresAtMs)}${expired ? '（已过期）' : ''}`);
    }
  }
} catch (error) {
  console.log(`桥未运行（${error?.message ?? error}）。`);
  console.log(`启动: node "$HOME/.kimi-code/plugins/managed/better-kimi-codes/components/workbuddy-links/bridge/server.mjs"`);
  console.log('或重启 Kimi Code 让 SessionStart hook 自动拉起桥，侧栏面板会自动出现。');
}
