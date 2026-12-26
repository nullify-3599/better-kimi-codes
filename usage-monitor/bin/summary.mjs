import { collectSummary, collectSessions, collectSessionDetail } from '../lib/collect.mjs';

const PORT = Number(process.env.USAGE_MONITOR_PORT || 18932);

const fmt = (n) => {
  if (n == null || !Number.isFinite(n)) return '--';
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
};
const pct = (x) => (x == null || !Number.isFinite(x) ? '--' : `${(x * 100).toFixed(1)}%`);
const dur = (ms) => {
  if (!Number.isFinite(ms) || ms <= 0) return '--';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = s / 60;
  if (m < 60) return `${Math.floor(m)}m${Math.round(s % 60)}s`;
  return `${(m / 60).toFixed(1)}h`;
};

const sum = collectSummary();
const sessions = collectSessions();
const pickId = sum.activeSessions.find((a) => sessions.some((s) => s.id === a.id))?.id || sum.activeSessionId || sessions[0]?.id || null;
const detail = pickId ? collectSessionDetail(pickId) : null;

const lines = [];
lines.push(`全局累计：${fmt(sum.totals.usage.total)} tokens（输入 ${fmt(sum.totals.usage.input)} · 输出 ${fmt(sum.totals.usage.output)}）`);
lines.push(`缓存命中率：${pct(sum.totals.cacheRate)}（缓存读 ${fmt(sum.totals.usage.inputCacheRead)} · 写入 ${fmt(sum.totals.usage.inputCacheCreation)}）`);
lines.push(`今日用量：${fmt(sum.today.usage.total)} tokens · ${sum.today.steps} 步 · ${sum.today.date}`);
lines.push(`会话 ${sum.totals.sessions} 个 · 轮次 ${sum.totals.turns} · 步骤 ${sum.totals.steps} · 平均首 token ${sum.totals.avgTtftMs != null ? `${sum.totals.avgTtftMs}ms` : '--'} · 速度 ${sum.totals.tokPerSec != null ? `${sum.totals.tokPerSec} tok/s` : '--'}`);
if (detail) {
  const u = detail.usage;
  lines.push('');
  lines.push(`当前会话：${detail.title || detail.id}`);
  lines.push(`  模型：${detail.lastModel || '--'}`);
  lines.push(`  用量：${fmt(u.total)} tokens（输入 ${fmt(u.input)} · 输出 ${fmt(u.output)}）`);
  lines.push(`  缓存命中率：${pct(detail.cacheRate)} · 上下文占用：${pct(detail.contextPct)}（${detail.lastContextTokens || 0} / ${detail.maxContextTokens || '--'}）`);
  lines.push(`  轮次 ${detail.turns} · 步骤 ${detail.stepCount} · 工具 ${detail.toolCalls} · 时长 ${dur(detail.durationMs)}`);
  lines.push(`  平均首 token ${detail.avgTtftMs != null ? `${detail.avgTtftMs}ms` : '--'} · 生成速度 ${detail.tokPerSec != null ? `${detail.tokPerSec} tok/s` : '--'}`);
}
lines.push('');
lines.push('侧栏面板：Kimi Code 桌面端侧栏底部的「用量监控」面板');

let alive = false;
try {
  const res = await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(800) });
  alive = res.ok;
} catch {}
if (!alive) lines.push(`本地统计服务未运行（127.0.0.1:${PORT}）：重启 Kimi Code 或按 Ctrl+R 重载，让 SessionStart hook 自动拉起。`);

console.log(lines.join('\n'));
