(() => {
  if (window.__umonPanelStarted) return;
  window.__umonPanelStarted = true;
  const API = 'http://127.0.0.1:18932';
  let summary = null;
  let sessionList = [];
  let ok = false;
  let loading = false;
  let lastBarSig = '';

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
  const num = (n) => { n = Number(n); return Number.isFinite(n) ? n : 0; };
  const fmtTokens = (n) => {
    n = num(n);
    if (n >= 1e12) return (n / 1e12).toFixed(2) + 'T';
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
    return String(Math.round(n));
  };
  const fmtPct = (x) => (x == null || !Number.isFinite(x) ? '--' : (x * 100).toFixed(1) + '%');
  const colorForPct = (pct) => {
    if (pct == null || !Number.isFinite(pct)) return 'var(--umon-text-3)';
    if (pct >= 0.9) return 'var(--umon-danger)';
    if (pct >= 0.75) return 'var(--umon-orange)';
    return 'var(--umon-green)';
  };
  const modelShort = (m) => {
    if (!m) return '';
    const parts = String(m).split('/');
    return parts[parts.length - 1];
  };

  function currentRouteSid() {
    try {
      const m = String(location.pathname || '').match(/\/sessions\/([^/?#]+)/);
      if (!m) return '';
      const sid = decodeURIComponent(m[1]);
      return /^(?!\.+$)[A-Za-z0-9._-]+$/.test(sid) ? sid : '';
    } catch (e) {
      return '';
    }
  }

  function currentDomSid() {
    try {
      const el = document.querySelector('.s-item.cur[data-session-id]');
      const sid = el && el.getAttribute('data-session-id');
      return sid && /^[A-Za-z0-9_-]+$/.test(sid) ? sid : '';
    } catch (e) {
      return '';
    }
  }

  function currentSession() {
    if (!summary) return null;
    const sid = currentDomSid() || currentRouteSid() || summary.activeSessionId || '';
    if (!sid) return null;
    return sessionList.find((s) => s && s.id === sid) || null;
  }

  async function getJson(path) {
    const r = await fetch(API + path, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  async function refresh() {
    if (loading) return;
    loading = true;
    try {
      const [sRes, lRes] = await Promise.allSettled([
        getJson('/api/summary'),
        getJson('/api/sessions'),
      ]);
      if (sRes.status === 'fulfilled' && sRes.value && sRes.value.totals) {
        summary = sRes.value;
        ok = true;
      } else {
        ok = false;
      }
      if (lRes.status === 'fulfilled' && lRes.value && Array.isArray(lRes.value.sessions)) {
        sessionList = lRes.value.sessions;
      }
    } catch (e) {
      ok = false;
    }
    loading = false;
    render();
    renderBar();
  }

  function tile(label, val, tip) {
    return '<div class="umon-tile"' + (tip ? ' title="' + esc(tip) + '"' : '') + '>' +
      '<div class="umon-tile-label">' + label + '</div>' +
      '<div class="umon-tile-val">' + val + '</div></div>';
  }

  function barItem(label, val, tip) {
    return '<span class="umon-cb-item"' + (tip ? ' title="' + esc(tip) + '"' : '') + '>' +
      '<span class="umon-cb-label">' + label + '</span>' +
      '<b>' + val + '</b></span>';
  }

  function renderBar() {
    const bar = document.getElementById('umon-chat-bar');
    if (!bar) return;
    const s = currentSession();
    if (!s) {
      if (bar.style.display !== 'none') bar.style.display = 'none';
      if (bar.innerHTML !== '') { bar.innerHTML = ''; lastBarSig = ''; }
      return;
    }
    const u = s.usage || {};
    const ctx = s.contextPct;
    const model = modelShort(s.lastModel);
    const sig = [s.id, s.updatedAt, u.total, u.input, u.output, s.cacheRate, ctx,
      s.lastContextTokens, s.avgTtftMs, s.tokPerSec, s.turns, s.stepCount, model].join('|');
    if (sig === lastBarSig && bar.style.display !== 'none') return;
    lastBarSig = sig;
    const ctxColor = colorForPct(ctx);
    const ctxW = ctx == null ? 0 : Math.max(0, Math.min(1, ctx)) * 100;
    let html = '';
    html += '<span class="umon-cb-tag" title="' + esc(s.title || '') + '">本会话</span>';
    html += '<span class="umon-cb-item" title="本会话累计 Token"><span class="umon-cb-label">总 Token</span><b>' + fmtTokens(u.total) + '</b></span>';
    html += barItem('输入', fmtTokens(u.input), '本会话输入 Token');
    html += barItem('输出', fmtTokens(u.output), '本会话输出 Token');
    html += barItem('缓存命中', fmtPct(s.cacheRate), '本会话缓存命中率');
    html += '<span class="umon-cb-item" title="上下文 ' + fmtTokens(s.lastContextTokens) + ' / ' +
      (s.maxContextTokens ? fmtTokens(s.maxContextTokens) : '--') + '">' +
      '<span class="umon-cb-label">上下文</span>' +
      '<b style="color:' + ctxColor + '">' + fmtPct(ctx) + '</b>' +
      '<span class="umon-cb-bar"><i style="width:' + ctxW.toFixed(1) + '%;background:' + ctxColor + '"></i></span></span>';
    html += barItem('首 token', s.avgTtftMs != null ? s.avgTtftMs + 'ms' : '--', '平均首 token 延迟');
    html += barItem('速度', s.tokPerSec != null ? s.tokPerSec + ' tok/s' : '-- tok/s', '平均生成速度');
    html += barItem('轮次', num(s.turns) + ' 轮 · ' + num(s.stepCount) + ' 步', '本会话轮次与步数');
    if (model) html += '<span class="umon-cb-model" title="' + esc(s.lastModel) + '">' + esc(model) + '</span>';
    bar.innerHTML = html;
    bar.style.display = '';
  }

  function render() {
    const host = document.getElementById('umon-panel-host');
    if (!host) return;
    if (!summary) {
      host.innerHTML =
        '<div class="umon-head"><span class="umon-dot off"></span><span class="umon-title">用量监控</span></div>' +
        '<div class="umon-offline">未连接本地服务 <code>127.0.0.1:18932</code>：启动或重载 Kimi Code 后由 SessionStart hook 自动拉起。</div>';
      return;
    }
    const t = summary.totals;
    const u = t.usage;
    const today = summary.today && summary.today.usage ? summary.today.usage.total : 0;

    let html = '';
    html += '<div class="umon-head">' +
      '<span class="umon-dot' + (ok ? '' : ' off') + '"></span>' +
      '<span class="umon-title">用量监控</span>' +
      '<button class="umon-icon-btn" type="button" data-act="refresh" title="立即刷新">\u27f3</button>' +
      '</div>';

    html += '<div class="umon-section-title"><span>总用量统计</span><span>今日 ' + fmtTokens(today) + '</span></div>';
    html += '<div class="umon-total-big">' +
      '<span class="umon-total-label">累计 Token</span>' +
      '<span class="umon-total-val">' + fmtTokens(u.total) + '</span>' +
      '</div>';
    html += '<div class="umon-tiles">' +
      tile('输入', fmtTokens(u.input), '累计输入 Token') +
      tile('输出', fmtTokens(u.output), '累计输出 Token') +
      tile('今日', fmtTokens(today), '今日累计 Token') +
      tile('会话', String(t.sessions), '会话总数') +
      '</div>';
    html += '<div class="umon-line">' +
      '<span>首 token ' + (t.avgTtftMs != null ? t.avgTtftMs + 'ms' : '--') + '</span>' +
      '<span>' + (t.tokPerSec != null ? t.tokPerSec + ' tok/s' : '-- tok/s') + '</span>' +
      '<span>' + t.turns + ' 轮 · ' + t.steps + ' 步</span>' +
      '</div>';

    const days = Array.isArray(summary.days) ? summary.days.slice(-7) : [];
    if (days.length) {
      let max = 1;
      days.forEach((x) => { if (x.usage.total > max) max = x.usage.total; });
      html += '<div class="umon-section-title" style="margin-top:10px"><span>近 7 天</span><span>今日 ' + fmtTokens(today) + '</span></div>';
      html += '<div class="umon-bars">' + days.map((x, i) => {
        const h = Math.max(4, Math.round(x.usage.total / max * 100));
        const todayBar = i === days.length - 1;
        return '<span' + (todayBar ? ' class="today"' : '') + ' style="height:' + h + '%" title="' +
          esc(x.date) + ' · ' + fmtTokens(x.usage.total) + ' tokens"></span>';
      }).join('') + '</div>';
    }
    if (!ok) {
      html += '<div class="umon-offline" style="margin-top:8px">本地服务未连接，显示的是上次数据</div>';
    }
    host.innerHTML = html;
  }

  function bindHost(host) {
    if (!host || host.__umonBound) return;
    host.__umonBound = true;
    host.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('[data-act="refresh"]') : null;
      if (btn) refresh();
    });
  }

  let refreshTimer = null;
  const tick = () => {
    const host = document.getElementById('umon-panel-host');
    if (host) bindHost(host);
    if (!refreshTimer) {
      refresh();
      refreshTimer = setInterval(refresh, 3000);
    }
    renderBar();
  };
  setInterval(tick, 700);
  tick();
})();
