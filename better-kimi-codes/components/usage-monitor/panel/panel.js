(() => {
  if (window.__umonPanelStarted) return;
  window.__umonPanelStarted = true;
  const API = 'http://127.0.0.1:18932';
  const UMON_REFRESH_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';
  const UMON_CLOSE_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
  let summary = null;
  let sessionList = [];
  let ok = false;
  let loading = false;
  let popoverOpen = false;
  let lastPopSig = '';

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
  const fmtPct = (x) => (x == null || !Number.isFinite(x) ? '—' : (x * 100).toFixed(1) + '%');
  const colorForPct = (pct) => {
    if (pct == null || !Number.isFinite(pct)) return 'var(--umon-text-3)';
    if (pct >= 0.9) return 'var(--umon-danger)';
    if (pct >= 0.75) return 'var(--umon-orange)';
    return 'var(--umon-green)';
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
    ensureHeaderToggle();
    renderSessionPopover();
  }

  function tile(label, val, tip) {
    return '<div class="umon-tile"' + (tip ? ' title="' + esc(tip) + '"' : '') + '>' +
      '<div class="umon-tile-label">' + label + '</div>' +
      '<div class="umon-tile-val">' + val + '</div></div>';
  }

  // ------------------------------------------------------ header toggle + popover
  const HEADER_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M4 20V10"/><path d="M10 20V4"/><path d="M16 20v-7"/><path d="M22 20H2"/></svg>';

  function ensureHeaderToggle() {
    const container = document.querySelector('.chat-header .ch-toggles') || document.querySelector('.ch-toggles');
    let btn = document.getElementById('umon-ch-toggle');
    if (!container) {
      if (btn) btn.remove();
      if (popoverOpen) { popoverOpen = false; lastPopSig = ''; renderSessionPopover(); }
      return;
    }
    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'umon-ch-toggle';
      btn.type = 'button';
      btn.className = 'umon-ch-toggle';
      btn.innerHTML = HEADER_ICON;
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        popoverOpen = !popoverOpen;
        lastPopSig = '';
        if (popoverOpen) {
          document.dispatchEvent(new CustomEvent('bkc:popover-open', { detail: 'umon-session' }));
          refresh();
        }
        ensureHeaderToggle();
        renderSessionPopover();
      });
    }
    if (btn.parentElement !== container) container.appendChild(btn);
    btn.classList.toggle('umon-open', popoverOpen);
    btn.title = popoverOpen ? '收起本会话用量' : '查看本会话用量';
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-expanded', popoverOpen ? 'true' : 'false');
  }

  function closePopover() {
    if (!popoverOpen) return;
    popoverOpen = false;
    lastPopSig = '';
    ensureHeaderToggle();
    renderSessionPopover();
  }

  function renderSessionPopover() {
    let pop = document.getElementById('umon-session-popover');
    if (!popoverOpen) {
      if (pop) pop.remove();
      return;
    }
    const btn = document.getElementById('umon-ch-toggle');
    if (!btn) {
      popoverOpen = false;
      if (pop) pop.remove();
      return;
    }
    const rect = btn.getBoundingClientRect();
    const width = 244;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width));
    const top = Math.max(8, Math.round(rect.bottom + 8));
    if (!pop) {
      pop = document.createElement('div');
      pop.id = 'umon-session-popover';
      pop.classList.add('bkc-skin');
      pop.className = 'umon-sp-pop';
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', '本会话用量');
      pop.addEventListener('click', (e) => {
        const close = e.target && e.target.closest ? e.target.closest('[data-act="close"]') : null;
        if (close) closePopover();
      });
      document.body.appendChild(pop);
    }
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
    pop.style.width = width + 'px';

    const s = currentSession();
    if (!s) {
      const emptyHtml = '<div class="umon-head">' +
        '<span class="umon-title">本会话</span>' +
        '<span class="umon-sp-close" data-act="close" title="关闭" aria-label="关闭">' + UMON_CLOSE_ICON + '</span></div>' +
        '<div class="umon-offline">当前没有活动会话</div>';
      if (pop.innerHTML !== emptyHtml) pop.innerHTML = emptyHtml;
      lastPopSig = '';
      return;
    }
    const u = s.usage || {};
    const ctx = s.contextPct;
    const ctxW = ctx == null ? 0 : Math.max(0, Math.min(1, ctx)) * 100;
    const ctxColor = colorForPct(ctx);
    const sig = [s.id, s.updatedAt, u.total, u.input, u.output, s.cacheRate, ctx, s.lastContextTokens,
      s.avgTtftMs, s.tokPerSec, s.turns, s.stepCount, ok].join('|');
    if (sig === lastPopSig && pop.innerHTML) return;
    lastPopSig = sig;

    let html = '<div class="umon-head">' +
      '<span class="umon-title">本会话</span>' +
      '<span class="umon-sp-close" data-act="close" title="关闭" aria-label="关闭">' + UMON_CLOSE_ICON + '</span>' +
      '</div>';
    html += '<div class="umon-total-big">' +
      '<span class="umon-total-label">总 Token</span>' +
      '<span class="umon-total-val">' + fmtTokens(u.total) + '</span>' +
      '</div>';
    html += '<div class="umon-tiles umon-sp-tiles">' +
      tile('输入', fmtTokens(u.input), '本会话输入 Token') +
      tile('输出', fmtTokens(u.output), '本会话输出 Token') +
      tile('缓存命中', fmtPct(s.cacheRate), '本会话缓存命中率') +
      '<div class="umon-tile" title="上下文 ' + fmtTokens(s.lastContextTokens) + ' / ' +
        (s.maxContextTokens ? fmtTokens(s.maxContextTokens) : '—') + '">' +
        '<div class="umon-tile-label">上下文</div>' +
        '<div class="umon-tile-val" style="color:' + ctxColor + '">' + fmtPct(ctx) + '</div>' +
        '<div class="umon-sp-ctxbar"><i style="width:' + ctxW.toFixed(1) + '%;background:' + ctxColor + '"></i></div>' +
      '</div>' +
      '</div>';
    html += '<div class="umon-line">' +
      '<span>首 token ' + (s.avgTtftMs != null ? s.avgTtftMs + 'ms' : '—') + '</span>' +
      '<span>' + (s.tokPerSec != null ? s.tokPerSec + ' tok/s' : '— tok/s') + '</span>' +
      '<span>' + num(s.turns) + ' 轮 · ' + num(s.stepCount) + ' 步</span>' +
      '</div>';
    pop.innerHTML = html;
  }

  // ------------------------------------------------------ sidebar total panel
  function render() {
    const host = document.getElementById('umon-panel-host');
    if (!host) return;
    if (!summary) {
      const offlineHtml =
        '<div class="umon-head"><span class="umon-title">用量监控</span></div>' +
        '<div class="umon-offline">未连接本地服务 <code>127.0.0.1:18932</code>：启动或重载 Kimi Code 后由 SessionStart hook 自动拉起。</div>';
      if (host.__umonHtml !== offlineHtml) {
        host.__umonHtml = offlineHtml;
        host.innerHTML = offlineHtml;
      }
      return;
    }
    const t = summary.totals;
    const u = t.usage;
    const today = summary.today && summary.today.usage ? summary.today.usage.total : 0;

    let html = '';
    html += '<div class="umon-head">' +
      '<span class="umon-title">用量监控</span>' +
      '<button class="umon-icon-btn" type="button" data-act="refresh" title="立即刷新" aria-label="立即刷新">' + UMON_REFRESH_ICON + '</button>' +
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
      '<span>首 token ' + (t.avgTtftMs != null ? t.avgTtftMs + 'ms' : '—') + '</span>' +
      '<span>' + (t.tokPerSec != null ? t.tokPerSec + ' tok/s' : '— tok/s') + '</span>' +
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
    if (host.__umonHtml === html) return;
    host.__umonHtml = html;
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
  let pollFast = null;
  const panelVisible = () => {
    const host = document.getElementById('umon-panel-host');
    if (!host) return false;
    const r = host.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const shouldPollFast = () => document.visibilityState !== 'hidden' && (popoverOpen || panelVisible());
  const tick = () => {
    const host = document.getElementById('umon-panel-host');
    if (host) { host.classList.add('bkc-skin'); bindHost(host); }
    ensureHeaderToggle();
    renderSessionPopover();
    const wantFast = shouldPollFast();
    if (refreshTimer === null) {
      refresh();
      refreshTimer = setInterval(refresh, wantFast ? 3000 : 15000);
      pollFast = wantFast;
    } else if (wantFast !== pollFast) {
      clearInterval(refreshTimer);
      pollFast = wantFast;
      refreshTimer = setInterval(refresh, wantFast ? 3000 : 15000);
      if (wantFast) refresh();
    }
  };

  document.addEventListener('click', (e) => {
    if (!popoverOpen) return;
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('#umon-session-popover') || t.closest('#umon-ch-toggle')) return;
    closePopover();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePopover();
  });
  document.addEventListener('bkc:popover-open', (e) => {
    if (e.detail !== 'umon-session' && popoverOpen) closePopover();
  });
  window.addEventListener('resize', () => {
    if (popoverOpen) { lastPopSig = ''; renderSessionPopover(); }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden' && (popoverOpen || panelVisible())) refresh();
  });
  setInterval(tick, 1000);
  tick();
})();
