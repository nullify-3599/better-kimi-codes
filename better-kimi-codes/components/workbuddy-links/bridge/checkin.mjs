// Daily check-in for the three providers, scheduled inside the bridge process.
//
// Each provider exposes checkinAccount(accountId) -> { status, message?, reward?, streak? }.
// Results are persisted per local day in state.checkin; failed accounts are
// retried automatically a limited number of times so a bridge that starts
// before the network is ready does not silently miss the day's check-in.
const PROVIDER_IDS = ['workbuddy-cn', 'workbuddy-global', 'trae-cn'];
const MAX_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [0, 10 * 60 * 1000, 30 * 60 * 1000];
const TICK_MS = 5 * 60 * 1000;
const DONE_STATUSES = new Set(['success', 'already', 'skip']);

function localDate(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeMessage(value) {
  return String((value && value.message) || value || '')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]')
    .replace(/((?:code|token|refresh_token|access_token)=)[^&\s]+/gi, '$1[redacted]')
    .slice(0, 240);
}

function normalizeRow(row) {
  const out = row && typeof row === 'object' ? { ...row } : { status: 'fail', message: '签到响应无效' };
  if (out.status === 'claimed') out.status = 'success';
  if (!['success', 'already', 'skip', 'fail'].includes(out.status)) out.status = 'fail';
  out.message = out.message ? safeMessage(out.message) : '';
  if (out.reward != null) {
    const n = Number(out.reward);
    out.reward = Number.isFinite(n) && n > 0 ? n : null;
  } else {
    out.reward = null;
  }
  if (out.streak != null) {
    const n = Number(out.streak);
    out.streak = Number.isFinite(n) && n > 0 ? n : 0;
  } else {
    out.streak = 0;
  }
  return out;
}

export function createCheckinManager({ providers, state, saveState, log }) {
  let running = false;
  let initialTimer = null;
  let tickTimer = null;

  function ensureState() {
    if (!state.checkin || typeof state.checkin !== 'object') {
      state.checkin = { date: '', results: {}, attempts: {}, retryAt: {}, startedAt: 0, finishedAt: 0, lastRunDate: '' };
    }
    const c = state.checkin;
    if (typeof c.date !== 'string') c.date = '';
    if (!c.results || typeof c.results !== 'object') c.results = {};
    if (!c.attempts || typeof c.attempts !== 'object') c.attempts = {};
    if (!c.retryAt || typeof c.retryAt !== 'object') c.retryAt = {};
    if (typeof c.startedAt !== 'number') c.startedAt = 0;
    if (typeof c.finishedAt !== 'number') c.finishedAt = 0;
    if (typeof c.lastRunDate !== 'string') c.lastRunDate = '';
    return c;
  }

  function rollover(c, today) {
    if (c.date === today) return false;
    c.date = today;
    c.results = {};
    c.attempts = {};
    c.retryAt = {};
    c.startedAt = 0;
    c.finishedAt = 0;
    c.lastRunDate = '';
    return true;
  }

  function status() {
    const c = ensureState();
    const today = localDate();
    const results = c.date === today ? c.results : {};
    const summary = { success: 0, already: 0, fail: 0, skip: 0, total: 0 };
    for (const pid of PROVIDER_IDS) {
      const bucket = results[pid] && typeof results[pid] === 'object' ? results[pid] : {};
      for (const row of Object.values(bucket)) {
        if (!row || typeof row !== 'object') continue;
        summary.total += 1;
        if (summary[row.status] != null) summary[row.status] += 1;
      }
    }
    return {
      today,
      date: c.date,
      running,
      lastRunDate: c.lastRunDate || '',
      startedAt: c.startedAt || 0,
      finishedAt: c.finishedAt || 0,
      results,
      summary,
    };
  }

  async function runTargets(targets, { today, manual }) {
    if (!targets.length) return { ...status(), skipped: true };
    if (running) return { ...status(), busy: true };
    running = true;
    const c = ensureState();
    if (c.date !== today) rollover(c, today);
    c.startedAt = Date.now();
    c.finishedAt = 0;
    saveState(state);
    try {
      for (let i = 0; i < targets.length; i += 1) {
        const { pid, provider, account } = targets[i];
        const key = `${pid}:${account.id}`;
        const n = (Number(c.attempts[key]) || 0) + 1;
        c.attempts[key] = n;
        let row;
        try {
          if (typeof provider.checkinAccount !== 'function') {
            row = { status: 'fail', message: '当前平台不支持自动签到' };
          } else {
            row = await provider.checkinAccount(account.id);
          }
        } catch (error) {
          row = { status: 'fail', message: safeMessage(error) };
        }
        row = normalizeRow(row);
        const previous = c.results[pid] && c.results[pid][account.id];
        if (previous && previous.date === today && previous.status === 'success' && row.status === 'already') {
          // Re-checking later the same day should not erase today's reward/streak.
          row = { ...previous, at: Date.now(), attempt: n };
        }
        const entry = {
          date: today,
          name: account.name || account.id,
          at: Date.now(),
          attempt: n,
          ...row,
        };
        if (!c.results[pid] || typeof c.results[pid] !== 'object') c.results[pid] = {};
        c.results[pid][account.id] = entry;
        if (DONE_STATUSES.has(entry.status)) {
          delete c.retryAt[key];
        } else if (n < MAX_ATTEMPTS) {
          const delay = RETRY_DELAYS_MS[Math.min(n, RETRY_DELAYS_MS.length - 1)] || RETRY_DELAYS_MS[1];
          c.retryAt[key] = Date.now() + delay;
        } else {
          delete c.retryAt[key];
        }
        log(`checkin ${pid}/${entry.name}: ${entry.status}${entry.reward ? ` +${entry.reward}` : ''}${entry.message ? ` ${entry.message}` : ''}`);
        saveState(state);
        if (i < targets.length - 1) await sleep(350);
      }
      c.finishedAt = Date.now();
      c.lastRunDate = today;
      saveState(state);
    } finally {
      running = false;
    }
    for (const pid of new Set(targets.map((t) => t.pid))) {
      const p = providers[pid];
      if (p && typeof p.credits === 'function') {
        Promise.resolve().then(() => p.credits(true)).catch(() => {});
      }
    }
    void manual;
    return status();
  }

  async function collectTargets(providerIds, today, { force, respectBackoff }) {
    const c = ensureState();
    const ids = (Array.isArray(providerIds) && providerIds.length ? providerIds : PROVIDER_IDS)
      .filter((id) => PROVIDER_IDS.includes(id) && providers[id]);
    const targets = [];
    const now = Date.now();
    for (const pid of ids) {
      const provider = providers[pid];
      let accounts = [];
      try { accounts = await provider.accounts(); } catch (error) { log(`checkin ${pid}: 读取账号失败 ${safeMessage(error)}`); continue; }
      for (const account of accounts || []) {
        if (!account || !account.id) continue;
        const key = `${pid}:${account.id}`;
        if (!force) {
          const existing = c.results[pid] && c.results[pid][account.id];
          if (existing && existing.date === today && DONE_STATUSES.has(existing.status)) continue;
          if ((Number(c.attempts[key]) || 0) >= MAX_ATTEMPTS) continue;
          if (respectBackoff && existing) {
            const retryAt = Number(c.retryAt[key]) || 0;
            if (retryAt > now) continue;
          }
        }
        targets.push({ pid, provider, account });
      }
    }
    return targets;
  }

  async function tick() {
    if (running) return;
    const today = localDate();
    const c = ensureState();
    if (rollover(c, today)) saveState(state);
    const targets = await collectTargets(PROVIDER_IDS, today, { force: false, respectBackoff: true });
    if (!targets.length) return;
    await runTargets(targets, { today, manual: false });
  }

  async function run(opts = {}) {
    if (running) return { ...status(), busy: true };
    const today = localDate();
    const c = ensureState();
    if (rollover(c, today)) saveState(state);
    const force = opts.force !== false;
    const targets = await collectTargets(opts.providers, today, { force, respectBackoff: false });
    return runTargets(targets, { today, manual: true });
  }

  function start(initialDelayMs = 2500) {
    stop();
    initialTimer = setTimeout(() => {
      initialTimer = null;
      tick().catch((error) => log(`checkin tick failed: ${safeMessage(error)}`));
    }, Math.max(0, Number(initialDelayMs) || 0));
    initialTimer.unref?.();
    tickTimer = setInterval(() => {
      tick().catch((error) => log(`checkin tick failed: ${safeMessage(error)}`));
    }, TICK_MS);
    tickTimer.unref?.();
  }

  function stop() {
    if (initialTimer) { clearTimeout(initialTimer); initialTimer = null; }
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  }

  return { status, run, tick, start, stop };
}
