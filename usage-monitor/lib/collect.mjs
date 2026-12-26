import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOME = process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
export const SESSIONS_DIR = path.join(HOME, 'sessions');
export const STATE_DIR = process.env.USAGE_MONITOR_STATE || path.join(HOME, 'usage-monitor');

const wireCache = new Map();
const configCache = { file: '', mtimeMs: 0, models: {} };

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function loadContextSizes() {
  const file = path.join(HOME, 'config.toml');
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return {};
  }
  if (configCache.file === file && configCache.mtimeMs === st.mtimeMs) return configCache.models;
  const models = {};
  try {
    let current = null;
    for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      const sec = /^\[models\."([^"]+)"\]$/.exec(line);
      if (sec) {
        current = sec[1];
        continue;
      }
      if (line.startsWith('[')) {
        current = null;
        continue;
      }
      if (!current) continue;
      const m = /^max_context_size\s*=\s*(\d+)/.exec(line);
      if (m) models[current] = Number(m[1]);
    }
  } catch {}
  configCache.file = file;
  configCache.mtimeMs = st.mtimeMs;
  configCache.models = models;
  return models;
}

function zeroUsage() {
  return { inputOther: 0, inputCacheRead: 0, inputCacheCreation: 0, input: 0, output: 0, total: 0 };
}

function addUsage(target, u) {
  target.inputOther += u.inputOther;
  target.inputCacheRead += u.inputCacheRead;
  target.inputCacheCreation += u.inputCacheCreation;
  target.input += u.input;
  target.output += u.output;
  target.total += u.total;
}

function normUsage(u) {
  const inputOther = Number(u?.inputOther) || 0;
  const inputCacheRead = Number(u?.inputCacheRead) || 0;
  const inputCacheCreation = Number(u?.inputCacheCreation) || 0;
  const output = Number(u?.output) || 0;
  const input = inputOther + inputCacheRead + inputCacheCreation;
  return { inputOther, inputCacheRead, inputCacheCreation, input, output, total: input + output };
}

function usageKey(u) {
  return `${u.inputOther}|${u.inputCacheRead}|${u.inputCacheCreation}|${u.output}`;
}

function cacheRate(u) {
  return u.input > 0 ? u.inputCacheRead / u.input : 0;
}

function dayKey(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function parseAgentWireUncached(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const records = [];
  const stepEnds = [];
  const out = { steps: [], turns: 0, durationMs: 0, toolCalls: 0, lastTime: 0 };
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    let o;
    try {
      o = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!o || typeof o !== 'object') continue;
    if (typeof o.time === 'number' && o.time > out.lastTime) out.lastTime = o.time;
    if (o.type === 'usage.record' && o.usage) {
      records.push({ n: normUsage(o.usage), model: o.model || null, time: o.time || 0 });
    } else if (o.type === 'context.append_loop_event') {
      const ev = o.event;
      if (!ev || typeof ev !== 'object') continue;
      if (ev.type === 'step.end' && ev.usage) stepEnds.push({ ev, n: normUsage(ev.usage), time: o.time || 0 });
      else if (ev.type === 'tool.call') out.toolCalls += 1;
    } else if (o.type === 'turn.ended') {
      out.turns += 1;
      if (Number.isFinite(o.durationMs)) out.durationMs += o.durationMs;
    }
  }

  const pools = new Map();
  records.forEach((r, i) => {
    const k = usageKey(r.n);
    if (!pools.has(k)) pools.set(k, []);
    pools.get(k).push(i);
  });
  const used = new Set();
  const steps = [];
  for (const se of stepEnds) {
    const ev = se.ev;
    const pool = pools.get(usageKey(se.n));
    let rec = null;
    if (pool && pool.length) {
      const idx = pool.shift();
      used.add(idx);
      rec = records[idx];
    }
    const alias = rec?.model || null;
    steps.push({
      model: alias || ev.model || null,
      modelShort: ev.model || (alias ? alias.split('/').pop() : null),
      usage: se.n,
      time: se.time || rec?.time || 0,
      turnId: ev.turnId ?? null,
      step: ev.step ?? null,
      ttftMs: Number.isFinite(ev.llmFirstTokenLatencyMs) ? ev.llmFirstTokenLatencyMs : null,
      streamMs: Number.isFinite(ev.llmStreamDurationMs) ? ev.llmStreamDurationMs : null,
    });
  }
  records.forEach((r, i) => {
    if (used.has(i)) return;
    steps.push({
      model: r.model,
      modelShort: r.model ? r.model.split('/').pop() : null,
      usage: r.n,
      time: r.time,
      turnId: null,
      step: null,
      ttftMs: null,
      streamMs: null,
    });
  });
  steps.sort((a, b) => a.time - b.time);
  out.steps = steps;
  return out;
}

function parseAgentWire(file) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  const hit = wireCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.value;
  const value = parseAgentWireUncached(file);
  wireCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, value });
  return value;
}

function resolveContextSize(alias, shortModel, sizes) {
  if (alias && sizes[alias]) return sizes[alias];
  if (shortModel) {
    for (const [key, size] of Object.entries(sizes)) {
      if (key === shortModel || key.endsWith('/' + shortModel)) return size;
    }
  }
  return null;
}

function loadSession(dir, projectId, sizes) {
  const state = readJsonFile(path.join(dir, 'state.json')) || {};
  const id = state.id || path.basename(dir);
  const agentsDir = path.join(dir, 'agents');
  let agentIds = [];
  try {
    agentIds = fs.readdirSync(agentsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {}
  const usage = zeroUsage();
  const stepsAll = [];
  const modelMap = new Map();
  const agents = [];
  let turns = 0;
  let durationMs = 0;
  let toolCalls = 0;
  let lastTime = 0;
  for (const agentId of agentIds) {
    const parsed = parseAgentWire(path.join(agentsDir, agentId, 'wire.jsonl'));
    if (!parsed) continue;
    if (!parsed.steps.length && !parsed.turns) continue;
    const aUsage = zeroUsage();
    for (const s of parsed.steps) {
      addUsage(aUsage, s.usage);
      addUsage(usage, s.usage);
      const key = s.model || 'unknown';
      if (!modelMap.has(key)) modelMap.set(key, zeroUsage());
      addUsage(modelMap.get(key), s.usage);
      stepsAll.push({ ...s, agent: agentId });
    }
    turns += parsed.turns;
    durationMs += parsed.durationMs;
    toolCalls += parsed.toolCalls;
    lastTime = Math.max(lastTime, parsed.lastTime);
    agents.push({ agentId, stepCount: parsed.steps.length, turns: parsed.turns, usage: aUsage });
  }
  stepsAll.sort((a, b) => a.time - b.time);
  const lastStep = stepsAll[stepsAll.length - 1] || null;
  const lastModel = lastStep?.model || null;
  const maxContextTokens = resolveContextSize(lastModel, lastStep?.modelShort, sizes);
  const lastContextTokens = lastStep ? lastStep.usage.input : 0;
  let ttftSum = 0;
  let ttftCount = 0;
  let streamMs = 0;
  let streamOut = 0;
  for (const s of stepsAll) {
    if (Number.isFinite(s.ttftMs) && s.ttftMs > 0) {
      ttftSum += s.ttftMs;
      ttftCount += 1;
    }
    if (Number.isFinite(s.streamMs) && s.streamMs > 0) {
      streamMs += s.streamMs;
      streamOut += s.usage.output;
    }
  }
  const cwd = String(state.cwd || '');
  const summary = {
    id,
    projectId,
    title: state.title || state.lastPrompt || id,
    cwd,
    project: cwd ? path.basename(cwd.replace(/[\\/]+$/, '')) : '',
    createdAt: Number(state.createdAt) || 0,
    updatedAt: Number(state.updatedAt) || lastTime || 0,
    usage,
    cacheRate: cacheRate(usage),
    turns,
    stepCount: stepsAll.length,
    toolCalls,
    agents,
    models: [...modelMap.entries()]
      .map(([model, u]) => ({ model, usage: u, cacheRate: cacheRate(u) }))
      .sort((a, b) => b.usage.total - a.usage.total),
    lastModel,
    lastContextTokens,
    maxContextTokens,
    contextPct: maxContextTokens ? lastContextTokens / maxContextTokens : null,
    avgTtftMs: ttftCount ? Math.round(ttftSum / ttftCount) : null,
    tokPerSec: streamMs > 0 ? Math.round((streamOut / (streamMs / 1000)) * 10) / 10 : null,
    durationMs,
    lastTime,
  };
  return { summary, steps: stepsAll };
}

function loadAll() {
  const sizes = loadContextSizes();
  const sessions = [];
  const stepsById = new Map();
  let projectDirs = [];
  try {
    projectDirs = fs.readdirSync(SESSIONS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return { sessions, stepsById, sizes };
  }
  for (const pid of projectDirs) {
    const projDir = path.join(SESSIONS_DIR, pid);
    let sids = [];
    try {
      sids = fs.readdirSync(projDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      continue;
    }
    for (const sid of sids) {
      if (!sid.startsWith('session_')) continue;
      const loaded = loadSession(path.join(projDir, sid), pid, sizes);
      sessions.push(loaded.summary);
      stepsById.set(loaded.summary.id, loaded.steps);
    }
  }
  sessions.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return { sessions, stepsById, sizes };
}

export function readActive() {
  const data = readJsonFile(path.join(STATE_DIR, 'active.json'));
  if (!data || typeof data !== 'object' || !data.sessions) return [];
  return Object.entries(data.sessions)
    .map(([id, v]) => ({ id, cwd: String(v?.cwd || ''), at: Number(v?.at) || 0, event: String(v?.event || '') }))
    .sort((a, b) => b.at - a.at);
}

export function collectSessions() {
  return loadAll().sessions;
}

export function collectSessionDetail(id) {
  const { sessions, stepsById } = loadAll();
  const s = sessions.find((x) => x.id === id);
  if (!s) return null;
  const steps = (stepsById.get(id) || []).map((st, i) => ({
    index: i + 1,
    time: st.time,
    agent: st.agent,
    model: st.model,
    modelShort: st.modelShort,
    turnId: st.turnId,
    step: st.step,
    usage: st.usage,
    ttftMs: st.ttftMs,
    streamMs: st.streamMs,
    speed: Number.isFinite(st.streamMs) && st.streamMs > 0 ? Math.round((st.usage.output / (st.streamMs / 1000)) * 10) / 10 : null,
  }));
  return { ...s, steps };
}

export function collectSummary() {
  const { sessions, stepsById } = loadAll();
  const totals = zeroUsage();
  const byModelMap = new Map();
  const byDayMap = new Map();
  let turns = 0;
  let stepTotal = 0;
  let durationMs = 0;
  let toolCalls = 0;
  let ttftSum = 0;
  let ttftCount = 0;
  let streamMs = 0;
  let streamOut = 0;
  for (const s of sessions) {
    addUsage(totals, s.usage);
    turns += s.turns;
    stepTotal += s.stepCount;
    durationMs += s.durationMs;
    toolCalls += s.toolCalls;
    for (const m of s.models) {
      if (!byModelMap.has(m.model)) byModelMap.set(m.model, { model: m.model, usage: zeroUsage(), sessions: 0, steps: 0 });
      const b = byModelMap.get(m.model);
      addUsage(b.usage, m.usage);
      b.sessions += 1;
    }
    for (const st of stepsById.get(s.id) || []) {
      if (st.model && byModelMap.has(st.model)) byModelMap.get(st.model).steps += 1;
      if (Number.isFinite(st.ttftMs) && st.ttftMs > 0) {
        ttftSum += st.ttftMs;
        ttftCount += 1;
      }
      if (Number.isFinite(st.streamMs) && st.streamMs > 0) {
        streamMs += st.streamMs;
        streamOut += st.usage.output;
      }
      if (!st.time) continue;
      const key = dayKey(st.time);
      if (!byDayMap.has(key)) byDayMap.set(key, { date: key, usage: zeroUsage(), steps: 0 });
      const d = byDayMap.get(key);
      addUsage(d.usage, st.usage);
      d.steps += 1;
    }
  }
  const now = new Date();
  const days = [];
  for (let i = 29; i >= 0; i -= 1) {
    const key = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i).getTime());
    const hit = byDayMap.get(key);
    days.push(hit
      ? { date: key, usage: hit.usage, steps: hit.steps, cacheRate: cacheRate(hit.usage) }
      : { date: key, usage: zeroUsage(), steps: 0, cacheRate: 0 });
  }
  const heatmap = [];
  for (let i = 90; i >= 0; i -= 1) {
    const key = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i).getTime());
    const hit = byDayMap.get(key);
    heatmap.push({ date: key, total: hit ? hit.usage.total : 0, steps: hit ? hit.steps : 0 });
  }
  const activeList = readActive();
  const ids = new Set(sessions.map((s) => s.id));
  let activeSessionId = null;
  for (const a of activeList) {
    if (ids.has(a.id)) {
      activeSessionId = a.id;
      break;
    }
  }
  if (!activeSessionId && sessions.length) activeSessionId = sessions[0].id;
  const today = days[days.length - 1];
  return {
    generatedAt: Date.now(),
    totals: {
      usage: totals,
      cacheRate: cacheRate(totals),
      turns,
      steps: stepTotal,
      toolCalls,
      sessions: sessions.length,
      durationMs,
      avgTtftMs: ttftCount ? Math.round(ttftSum / ttftCount) : null,
      tokPerSec: streamMs > 0 ? Math.round((streamOut / (streamMs / 1000)) * 10) / 10 : null,
    },
    today: { date: today.date, usage: today.usage, steps: today.steps, cacheRate: today.cacheRate },
    days,
    heatmap,
    byModel: [...byModelMap.values()].sort((a, b) => b.usage.total - a.usage.total),
    activeSessionId,
    activeSessions: activeList.slice(0, 8),
  };
}
