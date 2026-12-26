(() => {
  if (window.__wkblPanelStarted) return;
  window.__wkblPanelStarted = true;

  const BASE = 'http://127.0.0.1:18931';
  const TABS = ['workbuddy-cn', 'workbuddy-global', 'trae-cn'];
  const SHORT = { 'workbuddy-cn': '国内', 'workbuddy-global': '国际', 'trae-cn': 'Trae' };

  const readPref = (key, fallback) => {
    try {
      const v = localStorage.getItem(key);
      return v == null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  };
  const writePref = (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch (e) { /* 忽略 */ }
  };

  let token = '';
  let status = null;
  let online = false;
  let lastError = '';
  let activeTab = TABS.includes(readPref('wkbl.tab', '')) ? readPref('wkbl.tab', '') : TABS[0];
  let collapsed = readPref('wkbl.collapsed', '0') === '1';
  let openMenu = null;
  const loginState = {};
  const modelsOpen = {};
  const modelsData = {};
  const modelsLoading = {};
  const modelsError = {};
  const dirtyProviders = new Set();
  const busy = new Set();
  let toast = null;
  let loading = false;
  let started = false;
  const credits = {};
  const creditsLoading = {};
  const creditsError = {};
  const creditsFetchedAt = {};
  const creditsLastTry = {};
  let checkin = null;
  let checkinSig = '';
  let checkinLoading = false;
  let checkinRunning = false;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmtDate(ms) {
    if (!ms) return '—';
    try {
      return new Date(ms).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    } catch (e) {
      return '—';
    }
  }
  function accountState(a) {
    if (!a || !a.expiresAtMs) return { cls: 'muted', text: '无令牌' };
    if (a.expiresAtMs < Date.now()) return { cls: 'bad', text: '已过期' };
    if (a.expiresAtMs - Date.now() < 5 * 86400000) return { cls: 'warn', text: '即将过期' };
    return { cls: 'ok', text: '有效' };
  }
  function accountBadge(providerId, a) {
    const cr = creditOf(providerId, a.id);
    if (cr && cr.authExpired) return { cls: 'bad', text: '登录失效' };
    return accountState(a);
  }
  function authExpiredHint(kind, error) {
    const lead = kind === 'trae'
      ? '该账号登录已失效：用「无痕登录」重新登录它（或在 Trae IDE 重新登录后点「检测登录」）。'
      : '该账号登录已失效，请重新扫码登录。';
    return error ? lead + '\n' + error : lead;
  }
  function multiplierLabel(model) {
    const v = model && model.creditMultiplier;
    if (typeof v !== 'number' || !Number.isFinite(v)) return '';
    if (v === 0) return '免费';
    return Number(v.toFixed(2)) + '×';
  }
  function fmtCredits(n) {
    n = Number(n);
    if (!Number.isFinite(n)) return '—';
    if (n >= 10000) return (n / 1000).toFixed(1) + 'k';
    return String(Math.round(n * 100) / 100);
  }
  function fmtReset(ms) {
    if (!ms) return '';
    try {
      const d = new Date(ms);
      return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    } catch (e) {
      return '';
    }
  }
  function creditOf(providerId, accountId) {
    const c = credits[providerId];
    if (!c || !Array.isArray(c.accounts) || !accountId) return null;
    return c.accounts.find((r) => r.id === accountId) || null;
  }
  function freeQuotaEntry(providerId, accountId, modelId) {
    const p = status && status.providers ? status.providers[providerId] : null;
    const fq = (p && p.freeQuota) || {};
    const bucket = accountId ? fq[accountId] : null;
    const q = bucket && typeof bucket === 'object' ? bucket[modelId] : null;
    if (!q || typeof q !== 'object') return null;
    const resetAtMs = Number(q.resetAtMs) || 0;
    const resetPassed = resetAtMs > 0 && Date.now() >= resetAtMs;
    const percent = resetPassed ? 0 : Math.max(0, Math.min(100, Number(q.percent) || 0));
    return { percent, exhausted: !resetPassed && percent >= 100, resetAtMs, resetPassed };
  }
  function modelNameOf(providerId, modelId) {
    const md = modelsData[providerId];
    if (md && Array.isArray(md.models)) {
      const hit = md.models.find((m) => m.id === modelId);
      if (hit && (hit.name || hit.id)) return hit.name || hit.id;
    }
    return modelId;
  }
  function exhaustedFreeFor(providerId, accountId) {
    if (!accountId) return [];
    const p = status && status.providers ? status.providers[providerId] : null;
    const bucket = p && p.freeQuota && p.freeQuota[accountId];
    if (!bucket || typeof bucket !== 'object') return [];
    const out = [];
    for (const modelId of Object.keys(bucket)) {
      const q = freeQuotaEntry(providerId, accountId, modelId);
      if (q && q.exhausted) out.push({ id: modelId, name: modelNameOf(providerId, modelId), resetAtMs: q.resetAtMs });
    }
    return out;
  }
  function quotaBadgeHtml(providerId, account) {
    if (!account) return '';
    const exhausted = exhaustedFreeFor(providerId, account.id);
    if (!exhausted.length) return '';
    const detail = exhausted.map((m) => m.name + '：免费额度已用完' + (m.resetAtMs ? '（' + fmtReset(m.resetAtMs) + ' 重置）' : '')).join('\n');
    return '<span class="wkbl-badge bad wkbl-quota-badge" title="' + esc(detail) + '">免额用尽</span>';
  }
  function setToast(text, error) {
    if (toast && toast.timer) clearTimeout(toast.timer);
    toast = {
      text: String(text || ''),
      error: !!error,
      timer: setTimeout(() => { toast = null; render(); }, error ? 6000 : 3500),
    };
    render();
  }

  async function fetchToken() {
    const res = await fetch(BASE + '/api/panel-token', { cache: 'no-store' });
    if (!res.ok) throw new Error('panel-token HTTP ' + res.status);
    const data = await res.json();
    if (!data || typeof data.token !== 'string') throw new Error('无效的令牌响应');
    token = data.token;
  }

  async function api(path, options) {
    if (!token) await fetchToken();
    const doFetch = () => fetch(BASE + path, {
      ...(options || {}),
      cache: 'no-store',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + token,
        ...((options && options.headers) || {}),
      },
    });
    let res = await doFetch();
    if (res.status === 401) {
      await fetchToken();
      res = await doFetch();
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch (e) { data = { error: text }; }
    if (!res.ok) {
      const raw = data && (data.error?.message || data.error);
      const msg = typeof raw === 'string' ? raw : (raw ? JSON.stringify(raw) : ('HTTP ' + res.status));
      throw new Error(msg);
    }
    return data;
  }

  async function refreshStatus(options) {
    const opt = options || {};
    try {
      const s = await api('/api/status');
      if (s && s.providers) {
        status = s;
        online = true;
        lastError = '';
      } else {
        online = false;
        lastError = '状态响应无效';
      }
    } catch (e) {
      online = false;
      lastError = String((e && e.message) || e);
    }
    if (!opt.skipRender) render();
    paintComposerChip();
    if (composer.open) renderComposerMenu();
  }

  async function refreshCredits(providerId, force) {
    if (!providerId || creditsLoading[providerId]) return;
    creditsLoading[providerId] = true;
    creditsLastTry[providerId] = Date.now();
    creditsError[providerId] = '';
    if (!credits[providerId] && canAutoRender()) render();
    try {
      const r = await api('/api/credits?provider=' + encodeURIComponent(providerId) + (force ? '&force=1' : ''));
      if (r && Array.isArray(r.accounts)) {
        credits[providerId] = { at: r.at || Date.now(), accounts: r.accounts };
        creditsFetchedAt[providerId] = Date.now();
      }
    } catch (e) {
      creditsError[providerId] = String((e && e.message) || e);
    } finally {
      creditsLoading[providerId] = false;
      if (canAutoRender()) render();
      paintComposerChip();
      if (composer.open) renderComposerMenu();
    }
  }

  async function refreshAllCredits(force) {
    await Promise.all(TABS.map((id) => {
      if (!force && creditsLoading[id]) return Promise.resolve();
      const age = Date.now() - (creditsFetchedAt[id] || 0);
      const lastTryAge = Date.now() - (creditsLastTry[id] || 0);
      if (!force && credits[id] && age < 55000) return Promise.resolve();
      if (!force && creditsError[id] && lastTryAge < 30000) return Promise.resolve();
      return refreshCredits(id, force);
    }));
  }

  function checkinCounts() {
    const s = checkin && checkin.summary;
    if (s && typeof s === 'object') {
      return {
        success: Number(s.success) || 0,
        already: Number(s.already) || 0,
        fail: Number(s.fail) || 0,
        skip: Number(s.skip) || 0,
        total: Number(s.total) || 0,
      };
    }
    const out = { success: 0, already: 0, fail: 0, skip: 0, total: 0 };
    const results = (checkin && checkin.results) || {};
    for (const pid of TABS) {
      const bucket = results[pid];
      if (!bucket || typeof bucket !== 'object') continue;
      for (const row of Object.values(bucket)) {
        if (!row || typeof row !== 'object') continue;
        out.total += 1;
        if (out[row.status] != null) out[row.status] += 1;
      }
    }
    return out;
  }

  function checkinFor(providerId, accountId) {
    if (!checkin || !accountId) return null;
    const bucket = checkin.results && checkin.results[providerId];
    const row = bucket && bucket[accountId];
    if (!row || typeof row !== 'object') return null;
    if (row.date && checkin.today && row.date !== checkin.today) return null;
    return row;
  }

  function checkinDotHtml(providerId, accountId) {
    const row = checkinFor(providerId, accountId);
    if (!row) return '';
    let cls = 'wkbl-cdot';
    if (row.status === 'success' || row.status === 'already') cls += ' ok';
    else if (row.status === 'fail') cls += ' bad';
    let title = row.status === 'success' ? '今日签到成功' : row.status === 'already' ? '今日已签到' : row.status === 'skip' ? '无需签到' : '签到失败';
    if (row.reward) title += ' +' + row.reward + ' 分';
    if (row.streak) title += ' · 连签 ' + row.streak + ' 天';
    if (row.message) title += '：' + row.message;
    return '<span class="' + cls + '" title="' + esc(title) + '"></span>';
  }

  async function refreshCheckin(forceRender) {
    if (checkinLoading) return;
    checkinLoading = true;
    try {
      const r = await api('/api/checkin/status');
      if (r && typeof r === 'object') {
        const sig = JSON.stringify(r);
        if (sig !== checkinSig) {
          checkin = r;
          checkinSig = sig;
          if (forceRender || canAutoRender()) render();
        }
      }
    } catch (e) { /* bridge offline etc. */ } finally {
      checkinLoading = false;
    }
  }

  function syncDock() {
    document.documentElement.classList.toggle('wkbl-dock-open', !collapsed);
    const host = document.getElementById('wkbl-panel-host');
    if (host) {
      host.classList.toggle('wkbl-collapsed', collapsed);
      host.setAttribute('aria-hidden', collapsed ? 'true' : 'false');
    }
    const handle = document.getElementById('wkbl-dock-handle');
    if (handle) {
      handle.style.display = collapsed ? '' : 'none';
      if (!handle.__wkblBound) {
        handle.__wkblBound = true;
        handle.addEventListener('click', (e) => {
          e.stopPropagation();
          openMenu = null;
          collapsed = false;
          writePref('wkbl.collapsed', '0');
          render();
        });
      }
    }
  }

  function headerSummary() {
    if (!status) return '';
    const p = (status.providers || {})[activeTab];
    const accounts = (p && p.accounts) || [];
    const cur = accounts.find((a) => a.selected === true);
    return SHORT[activeTab] + ' · ' + (cur ? (cur.name || cur.id) : '未登录');
  }

  function headerHtml() {
    const checkinBusy = checkinRunning || !!(checkin && checkin.running);
    const counts = checkinCounts();
    let checkinTitle = '今日自动签到（点击立即检查）';
    if (checkinBusy) checkinTitle = '正在签到…';
    else if (counts.fail > 0) checkinTitle = '今日签到：成功 ' + counts.success + '，已签 ' + counts.already + '，失败 ' + counts.fail + '（点击重试）';
    else if (counts.total > 0) checkinTitle = '今日签到：已完成 ' + (counts.success + counts.already) + ' / ' + counts.total + '（点击重新检查）';
    let html = '<div class="wkbl-head">' +
      '<span class="wkbl-dot' + (online ? '' : ' off') + '" title="' + (online ? '桥运行中' : '桥未连接') + '"></span>' +
      '<span class="wkbl-title">WorkBuddy / Trae</span>' +
      '<span class="wkbl-grow"></span>' +
      '<button class="wkbl-icon-btn wkbl-checkin-btn' + (counts.fail > 0 ? ' has-fail' : '') + '" type="button" data-act="checkin" title="' + esc(checkinTitle) + '"' + (checkinBusy ? ' disabled' : '') + '>' + (checkinBusy ? '\u2026' : '\u2713') + '</button>' +
      '<button class="wkbl-icon-btn" type="button" data-act="refresh" title="刷新状态">\u21bb</button>' +
      '<button class="wkbl-icon-btn" type="button" data-act="toggle-collapse" title="' + (collapsed ? '展开面板' : '收起面板') + '">' + (collapsed ? '\u25be' : '\u25b4') + '</button>' +
      '</div>';
    if (collapsed) {
      if (online && status) html += '<div class="wkbl-meta">' + esc(headerSummary()) + '</div>';
      else if (!online) html += '<div class="wkbl-meta">桥未连接</div>';
    }
    if (toast) html += '<div class="wkbl-toast' + (toast.error ? ' error' : '') + '">' + esc(toast.text) + '</div>';
    return html;
  }

  function tabsHtml() {
    return '<div class="wkbl-tabs" role="tablist">' + TABS.map((id) =>
      '<button class="wkbl-tab' + (id === activeTab ? ' active' : '') + '" type="button" role="tab" aria-selected="' + (id === activeTab) + '" data-act="tab" data-provider="' + id + '">' + SHORT[id] + '</button>'
    ).join('') + '</div>';
  }

  function modelsHtml(id, kind, catalogModels) {
    const p0 = status && status.providers ? status.providers[id] : null;
    const curAcct0 = ((p0 && p0.accounts) || []).find((a) => a.selected === true);
    const curId = curAcct0 ? curAcct0.id : '';
    const md = modelsData[id];
    const disabledSet = md ? new Set(md.disabled || []) : null;
    const enabled = md ? md.models.filter((m) => !disabledSet.has(m.id)).length : 0;
    const exhaustedFree = md
      ? md.models.filter((m) => m.creditMultiplier === 0 && (freeQuotaEntry(id, curId, m.id) || {}).exhausted === true)
      : [];
    let warnHtml = '';
    if (exhaustedFree.length) {
      const resets = exhaustedFree.map((m) => (freeQuotaEntry(id, curId, m.id) || {}).resetAtMs).filter((x) => x > 0);
      const soonest = resets.length ? Math.min(...resets) : 0;
      warnHtml = '<div class="wkbl-quota-warn" title="免费模型的额度已用完，重置后可继续使用">' +
        '免费额度已用完：' + exhaustedFree.map((m) => esc(m.name || m.id)).join('、') +
        (soonest ? '（' + esc(fmtReset(soonest)) + ' 重置）' : '') + '</div>';
    }
    let html = '<div class="wkbl-models-head"><button class="wkbl-models-toggle" type="button" data-act="toggle-models" data-provider="' + id + '">' +
      (modelsOpen[id] ? '\u25be ' : '\u25b8 ') + '模型与倍率' +
      (md ? '（已启用 ' + enabled + ' / ' + md.models.length + '）' : '（' + catalogModels + '）') +
      '</button></div>' + warnHtml;
    if (!modelsOpen[id]) return html;
    if (modelsLoading[id]) {
      return html + '<div class="wkbl-model-box"><div class="wkbl-meta">加载中…</div></div>';
    }
    if (modelsError[id]) {
      return html + '<div class="wkbl-model-box"><div class="wkbl-error">' + esc(modelsError[id]) + '</div>' +
        '<div class="wkbl-btns"><button class="wkbl-btn wkbl-btn-sm" type="button" data-act="reload-models" data-provider="' + id + '">重试</button></div></div>';
    }
    if (!md) return html;
    if (!md.models.length) {
      return html + '<div class="wkbl-model-box"><div class="wkbl-meta">目录为空</div></div>';
    }
    const rows = md.models.map((m) => {
      const off = disabledSet.has(m.id);
      const label = multiplierLabel(m);
      let cls = label === '免费' ? 'ok' : (label ? 'warn' : '');
      let badgeText = label || '—';
      let badgeTitle = '';
      if (m.creditMultiplier === 0) {
        const q = freeQuotaEntry(id, curId, m.id);
        if (q) {
          const reset = q.resetAtMs ? '，' + fmtReset(q.resetAtMs) + ' 重置' : '';
          if (q.exhausted) {
            badgeText = '免费额度已用完';
            cls = 'bad';
            badgeTitle = '免费额度已用完' + reset;
          } else if (q.percent > 0) {
            badgeText = '免费 · 已用 ' + Math.round(q.percent) + '%';
            cls = q.percent >= 80 ? 'warn' : 'ok';
            badgeTitle = '免费额度已用 ' + Math.round(q.percent) + '%' + reset;
          } else {
            badgeTitle = '免费额度未使用' + reset;
          }
        }
      }
      return '<label class="wkbl-model-row' + (off ? ' off' : '') + (cls === 'bad' ? ' exhausted' : '') + '">' +
        '<input type="checkbox" class="wkbl-model-check" data-provider="' + id + '" data-id="' + esc(m.id) + '"' + (off ? '' : ' checked') + '>' +
        '<span class="wkbl-model-name" title="' + esc(m.name || m.id) + '">' + esc(m.name || m.id) + '</span>' +
        '<span class="wkbl-mult' + (cls ? ' ' + cls : '') + '"' + (badgeTitle ? ' title="' + esc(badgeTitle) + '"' : '') + '>' + esc(badgeText) + '</span>' +
        '</label>';
    }).join('');
    html += '<div class="wkbl-model-box">' +
      '<div class="wkbl-model-tools"><span>已启用 ' + enabled + ' / ' + md.models.length + '</span>' +
      '<span class="wkbl-model-tool-btns">' +
        '<button class="wkbl-link-btn" type="button" data-act="models-all" data-provider="' + id + '">全选</button>' +
        '<button class="wkbl-link-btn" type="button" data-act="models-none" data-provider="' + id + '">全不选</button>' +
        '<button class="wkbl-link-btn primary" type="button" data-act="models-save" data-provider="' + id + '">保存</button>' +
      '</span></div>' +
      '<div class="wkbl-model-list" data-models="' + id + '">' + rows + '</div>' +
      '</div>';
    return html;
  }

  function providerHtml(id) {
    const p = (status.providers || {})[id];
    if (!p) return '<div class="wkbl-offline">未找到链路 ' + esc(id) + '</div>';
    const kind = id.startsWith('workbuddy') ? 'workbuddy' : 'trae';
    const accounts = p.accounts || [];
    const cur = accounts.find((a) => a.selected === true);
    const isBusy = busy.has(id);
    const dis = isBusy ? ' disabled' : '';

    let html = '<div class="wkbl-acct"><div class="wkbl-acct-top"><span class="wkbl-label">当前账号</span>';
    if (accounts.length === 0) {
      html += '<span class="wkbl-acct-empty">' + (kind === 'workbuddy' ? '未登录' : '未检测到') + '</span>';
    } else {
      const name = cur ? (cur.name || cur.id) : '未选择';
      html += '<span class="wkbl-switch"><button class="wkbl-acct-btn" type="button" data-act="acct-toggle" data-provider="' + id + '" aria-haspopup="true" aria-expanded="' + (openMenu === id) + '">' +
        '<span class="wkbl-acct-name">' + esc(name) + '</span><span class="wkbl-chev">\u25be</span></button>';
      if (openMenu === id) {
        html += '<div class="wkbl-menu" role="menu">' + accounts.map((a) => {
          const st = accountBadge(id, a);
          const cr = creditOf(id, a.id);
          let creditHtml = '';
          if (cr && cr.authExpired) {
            creditHtml = '<span class="wkbl-menu-credit err" title="' + esc(authExpiredHint(kind, cr.error)) + '">' + (cr.last ? '上次 ' + fmtCredits(cr.last.total) : '登录失效') + '</span>';
          } else if (cr && cr.error) {
            creditHtml = '<span class="wkbl-menu-credit err" title="' + esc(cr.error) + '">—</span>';
          } else if (cr) {
            creditHtml = '<span class="wkbl-menu-credit" title="剩余积分">' + fmtCredits(cr.total) + '<i>分</i></span>';
          }
          return '<button class="wkbl-menu-item" type="button" role="menuitem" data-act="acct-pick" data-provider="' + id + '" data-id="' + esc(a.id) + '">' +
            checkinDotHtml(id, a.id) +
            '<span class="wkbl-menu-name">' + esc(a.name || a.id) + '</span>' +
            creditHtml +
            quotaBadgeHtml(id, a) +
            (a.selected === true ? '<span class="wkbl-check">\u2713</span>' : '<span class="wkbl-badge ' + st.cls + '">' + st.text + '</span>') +
            '</button>';
        }).join('') + '</div>';
      }
      html += '</span>';
      if (cur && openMenu !== id) {
        const st = accountBadge(id, cur);
        html += checkinDotHtml(id, cur.id);
        html += quotaBadgeHtml(id, cur);
        html += '<span class="wkbl-badge ' + st.cls + '"' + (st.text === '登录失效' ? ' title="' + esc(authExpiredHint(kind, creditOf(id, cur.id) && creditOf(id, cur.id).error)) + '"' : '') + '>' + st.text + '</span>';
      }
    }
    html += '</div>';

    if (accounts.length > 0) {
      const curCredits = cur ? creditOf(id, cur.id) : null;
      html += '<div class="wkbl-credits">' +
        '<span class="wkbl-credits-label">剩余积分</span>';
      if (curCredits && !curCredits.error) {
        html += '<span class="wkbl-credits-val">' + fmtCredits(curCredits.total) + '</span>';
        if (kind === 'workbuddy' && curCredits.expiringSoon > 0) {
          html += '<span class="wkbl-badge warn" title="3 天内即将到期">' + fmtCredits(curCredits.expiringSoon) + ' 将到期</span>';
        }
      } else if (curCredits && curCredits.error) {
        if (curCredits.authExpired) {
          if (curCredits.last) {
            html += '<span class="wkbl-credits-val last" title="上次成功读数 ' + esc(fmtDate(curCredits.last.at)) + '">' + fmtCredits(curCredits.last.total) + '</span>' +
              '<span class="wkbl-credits-sub">上次读数</span>' +
              '<span class="wkbl-credits-err" title="' + esc(authExpiredHint(kind, curCredits.error)) + '">登录失效</span>';
          } else {
            html += '<span class="wkbl-credits-val">—</span><span class="wkbl-credits-err" title="' + esc(authExpiredHint(kind, curCredits.error)) + '">登录失效</span>';
          }
        } else {
          html += '<span class="wkbl-credits-val">—</span><span class="wkbl-credits-err" title="' + esc(curCredits.error) + '">读取失败</span>';
        }
      } else if (creditsError[id]) {
        html += '<span class="wkbl-credits-val">—</span><span class="wkbl-credits-err" title="' + esc(creditsError[id]) + '">读取失败</span>';
      } else {
        html += '<span class="wkbl-credits-val">—</span><span class="wkbl-credits-sub">' + (creditsLoading[id] ? '读取中…' : '未读取') + '</span>';
      }
      html += '<button class="wkbl-link-btn wkbl-credits-refresh" type="button" data-act="refresh-credits" data-provider="' + id + '"' +
        (creditsLoading[id] ? ' disabled' : '') + '>' + (creditsLoading[id] ? '读取中' : '刷新') + '</button>';
      html += '</div>';

      if (curCredits && curCredits.authExpired) {
        const validOthers = accounts.filter((a) => a.id !== cur.id && !(creditOf(id, a.id) || {}).authExpired);
        html += '<div class="wkbl-hint bad">' + (kind === 'trae'
          ? '登录已失效：用「无痕登录」重新登录该账号'
          : '该账号登录已失效：请重新扫码登录') +
          (validOthers.length
            ? '<span class="wkbl-hint-switch">或切换到：' + validOthers.map((a) =>
                '<button class="wkbl-link-btn" type="button" data-act="acct-pick" data-provider="' + id + '" data-id="' + esc(a.id) + '">' + esc(a.name || a.id) + '</button>').join('') + '</span>'
            : '') +
          '</div>';
      }
    }

    if (p.catalog && p.catalog.error) html += '<div class="wkbl-error">模型目录：' + esc(p.catalog.error) + '</div>';

    html += '<div class="wkbl-btns">';
    if (kind === 'workbuddy') {
      html += '<button class="wkbl-btn primary" type="button" data-act="login" data-provider="' + id + '"' + dis + '>扫码登录</button>';
    } else {
      html += '<button class="wkbl-btn primary" type="button" data-act="login" data-provider="' + id + '"' + dis + '>浏览器登录</button>';
      html += '<button class="wkbl-btn" type="button" data-act="login-private" data-provider="' + id + '" title="在无痕窗口打开授权页，用于登录另一个 Trae 账号"' + dis + '>无痕登录</button>';
      html += '<button class="wkbl-btn" type="button" data-act="rescan" data-provider="' + id + '"' + dis + '>检测登录</button>';
    }
    html += '<button class="wkbl-btn" type="button" data-act="refresh-token" data-provider="' + id + '"' + dis + '>刷新令牌</button>';
    html += '<button class="wkbl-btn" type="button" data-act="refresh-catalog" data-provider="' + id + '"' + dis + '>刷新模型</button>';
    html += '<button class="wkbl-btn" type="button" data-act="sync-models" data-provider="' + id + '"' + dis + '>同步到配置</button>';
    html += '</div>';
    html += '</div>';

    if (accounts.length === 0) {
      html += '<div class="wkbl-meta">' + (kind === 'workbuddy'
        ? '还没有账号，点击「扫码登录」添加。'
        : '点击「浏览器登录」在浏览器中登录添加 Trae 账号；或在 Trae IDE 登录后点「检测登录」。') + '</div>';
    }

    if (loginState[id]) {
      const ls = loginState[id];
      const traeBox = kind === 'trae';
      html += '<div class="wkbl-login">' +
        '<div class="wkbl-login-text">' + (traeBox
          ? '在' + (ls.private ? '无痕窗口' : '浏览器') + '完成 Trae 授权后会添加并切换账号（未打开可复制下方链接）。'
          : '在浏览器中打开下面的链接完成登录，完成后这里会自动更新：') + '</div>' +
        '<a class="wkbl-login-url" href="' + esc(ls.url) + '" target="_blank" rel="noopener">' + esc(ls.url) + '</a>' +
        '<div class="wkbl-login-hint' + (ls.error ? ' error' : '') + '">' + (ls.error ? esc(ls.error) : '等待登录…') + '</div>' +
        (traeBox
          ? '<div class="wkbl-login-paste-row"><input class="wkbl-login-paste" type="text" value="' + esc(ls.paste || '') + '" placeholder="若未自动完成，粘贴登录后浏览器地址栏的完整链接" spellcheck="false">' +
            '<button class="wkbl-btn wkbl-btn-sm" type="button" data-act="submit-callback" data-provider="' + id + '">完成登录</button></div>'
          : '') +
        '<div class="wkbl-btns">' +
          '<button class="wkbl-btn wkbl-btn-sm" type="button" data-act="copy-login" data-provider="' + id + '">复制链接</button>' +
          '<button class="wkbl-btn wkbl-btn-sm" type="button" data-act="cancel-login" data-provider="' + id + '">取消</button>' +
        '</div>' +
        '</div>';
    }

    html += modelsHtml(id, kind, (p.catalog && p.catalog.models) || 0);
    return html;
  }

  function render() {
    const host = document.getElementById('wkbl-panel-host');
    if (!host) return;
    bindHost(host);
    syncDock();
    let html = headerHtml();
    if (!collapsed) {
      if (!online) {
        html += '<div class="wkbl-offline">未连接本地桥 <code>127.0.0.1:18931</code>' +
          (lastError ? '（' + esc(lastError) + '）' : '') +
          '。<br>重启 Kimi Code 或按 Ctrl+R 重载后由 SessionStart hook 自动拉起。</div>';
      } else if (!status) {
        html += '<div class="wkbl-offline">加载中…</div>';
      } else {
        html += tabsHtml() + providerHtml(activeTab);
      }
    }
    host.innerHTML = html;
  }

  function updateLoginHint(provider) {
    if (provider !== activeTab) return;
    const host = document.getElementById('wkbl-panel-host');
    const ls = loginState[provider];
    if (!host || !ls) return;
    const hint = host.querySelector('.wkbl-login-hint');
    if (!hint) return;
    hint.textContent = ls.error || '等待登录…';
    hint.classList.toggle('error', !!ls.error);
  }

  function updateModelCount(provider) {
    const box = document.querySelector('.wkbl-model-list[data-models="' + provider + '"]');
    if (!box) return;
    const all = box.querySelectorAll('input.wkbl-model-check');
    let checked = 0;
    all.forEach((cb) => { if (cb.checked) checked += 1; });
    const wrap = box.closest('.wkbl-model-box');
    const label = wrap ? wrap.querySelector('.wkbl-model-tools span') : null;
    if (label) label.textContent = '已启用 ' + checked + ' / ' + all.length;
  }

  async function loadModels(provider) {
    if (modelsLoading[provider]) return;
    modelsLoading[provider] = true;
    modelsError[provider] = '';
    render();
    try {
      const r = await api('/api/models?provider=' + encodeURIComponent(provider));
      modelsData[provider] = {
        models: Array.isArray(r.models) ? r.models : [],
        disabled: Array.isArray(r.disabled) ? r.disabled : [],
      };
      dirtyProviders.delete(provider);
    } catch (e) {
      modelsError[provider] = String((e && e.message) || e);
    } finally {
      modelsLoading[provider] = false;
      render();
    }
  }

  async function startLogin(provider, options) {
    if (busy.has(provider)) return;
    busy.add(provider);
    render();
    try {
      const res = await api('/api/' + provider + '/login/start', { method: 'POST', body: JSON.stringify(options || {}) });
      if (res && res.error) {
        setToast(String(res.error), true);
        return;
      }
      if (!res || !res.loginId || !res.verificationUri) {
        setToast('登录服务响应无效', true);
        return;
      }
      const ls = { loginId: res.loginId, url: res.verificationUri, error: '', paste: '', private: !!(options && options.private) };
      loginState[provider] = ls;
      ls.timer = setInterval(() => { pollLogin(provider).catch(() => {}); }, 2000);
    } catch (e) {
      setToast(String((e && e.message) || e), true);
    } finally {
      busy.delete(provider);
      render();
    }
  }

  async function pollLogin(provider) {
    const ls = loginState[provider];
    if (!ls) return;
    let r;
    try {
      r = await api('/api/' + provider + '/login/poll?loginId=' + encodeURIComponent(ls.loginId));
    } catch (e) {
      return;
    }
    if (!r) return;
    if (!r.done) {
      const hint = typeof r.hint === 'string' ? r.hint : '';
      if (hint !== (ls.hint || '')) {
        ls.hint = hint;
        ls.error = hint;
        updateLoginHint(provider);
      }
      return;
    }
    clearInterval(ls.timer);
    if (r.error) {
      ls.error = String(r.error);
      updateLoginHint(provider);
      setTimeout(() => {
        if (loginState[provider] === ls) {
          delete loginState[provider];
          render();
        }
      }, 4000);
      return;
    }
    delete loginState[provider];
    delete modelsData[provider];
    await refreshStatus({ skipRender: true });
    await refreshCredits(provider, true);
    setToast('登录成功' + (r.account && r.account.name ? '：' + r.account.name : ''));
  }

  async function runAction(provider, fn) {
    if (busy.has(provider)) return;
    busy.add(provider);
    render();
    try {
      await fn();
    } catch (e) {
      setToast(String((e && e.message) || e), true);
    } finally {
      busy.delete(provider);
      render();
    }
  }

  async function runCheckin() {
    if (checkinRunning) return;
    checkinRunning = true;
    render();
    try {
      const r = await api('/api/checkin/run', { method: 'POST', body: JSON.stringify({ force: true }) });
      if (r && r.error) throw new Error(r.error);
      if (r && r.busy) {
        await refreshCheckin(true);
        setToast('签到进行中');
        return;
      }
      if (r && typeof r === 'object') {
        checkin = r;
        checkinSig = JSON.stringify(r);
      }
      await Promise.all(TABS.map((id) => refreshCredits(id, true)));
      const counts = checkinCounts();
      if (counts.fail > 0) {
        setToast('签到完成：成功 ' + counts.success + '，已签 ' + counts.already + '，失败 ' + counts.fail, true);
      } else {
        setToast('今日签到完成：' + (counts.success + counts.already) + ' / ' + counts.total);
      }
    } catch (e) {
      setToast(String((e && e.message) || e), true);
    } finally {
      checkinRunning = false;
      render();
    }
  }

  async function onClick(e) {
    const btn = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
    if (!btn) {
      if (openMenu !== null) {
        openMenu = null;
        render();
      }
      return;
    }
    const act = btn.getAttribute('data-act');
    const provider = btn.getAttribute('data-provider') || activeTab;
    if (act !== 'acct-toggle' && act !== 'acct-pick' && openMenu !== null) openMenu = null;

    if (act === 'checkin') {
      await runCheckin();
      return;
    }
    if (act === 'refresh') {
      await refreshStatus();
      await refreshAllCredits(true);
      await refreshCheckin(true);
      return;
    }
    if (act === 'refresh-credits') {
      await refreshCredits(provider, true);
      return;
    }
    if (act === 'toggle-collapse') {
      collapsed = !collapsed;
      if (collapsed) openMenu = null;
      writePref('wkbl.collapsed', collapsed ? '1' : '0');
      render();
      if (!collapsed) {
        refreshAllCredits(false).catch(() => {});
        refreshCheckin().catch(() => {});
      }
      return;
    }
    if (act === 'tab') {
      activeTab = provider;
      writePref('wkbl.tab', provider);
      openMenu = null;
      render();
      refreshCredits(provider).catch(() => {});
      return;
    }
    if (act === 'acct-toggle') {
      openMenu = openMenu === provider ? null : provider;
      render();
      return;
    }
    if (act === 'acct-pick') {
      const accountId = btn.getAttribute('data-id') || '';
      openMenu = null;
      const targetCredits = creditOf(provider, accountId);
      if (targetCredits && targetCredits.authExpired) {
        setToast(provider === 'trae-cn'
          ? '登录已失效：用「无痕登录」重新登录该账号'
          : '该账号登录已失效：请重新扫码登录', true);
        render();
        return;
      }
      await runAction(provider, async () => {
        await api('/api/select', { method: 'POST', body: JSON.stringify({ provider, accountId }) });
        await refreshStatus({ skipRender: true });
        await refreshCredits(provider, true);
        setToast('已切换当前账号');
      });
      return;
    }
    if (act === 'refresh-token') {
      await runAction(provider, async () => {
        const path = provider.startsWith('workbuddy') ? '/api/' + provider + '/refresh' : '/api/trae-cn/refresh';
        await api(path, { method: 'POST', body: '{}' });
        await refreshStatus({ skipRender: true });
        await refreshCredits(provider, true);
        setToast('令牌已刷新');
      });
      return;
    }
    if (act === 'refresh-catalog') {
      await runAction(provider, async () => {
        const path = provider.startsWith('workbuddy') ? '/api/' + provider + '/catalog/refresh' : '/api/trae-cn/discover';
        const r = await api(path, { method: 'POST', body: '{}' });
        delete modelsData[provider];
        dirtyProviders.delete(provider);
        await refreshStatus({ skipRender: true });
        setToast('模型目录已刷新' + (typeof r.count === 'number' ? '：' + r.count + ' 个' : ''));
        if (modelsOpen[provider]) loadModels(provider);
      });
      return;
    }
    if (act === 'sync-models') {
      await runAction(provider, async () => {
        const r = await api('/api/sync-models', { method: 'POST', body: '{}' });
        setToast(r && r.wrote ? '已更新 config.toml；重启或 /reload 后生效' : 'config.toml 已是最新');
      });
      return;
    }
    if (act === 'rescan') {
      await runAction('trae-cn', async () => {
        const r = await api('/api/trae-cn/rescan', { method: 'POST', body: '{}' });
        await refreshStatus({ skipRender: true });
        await refreshCredits('trae-cn', true);
        setToast('已重新检测：' + (typeof r.accounts === 'number' ? r.accounts : 0) + ' 个账号');
      });
      return;
    }
    if (act === 'login') {
      await startLogin(provider);
      return;
    }
    if (act === 'login-private') {
      const old = loginState[provider];
      if (old && old.timer) clearInterval(old.timer);
      delete loginState[provider];
      await startLogin(provider, { private: true });
      return;
    }
    if (act === 'copy-login') {
      const ls = loginState[provider];
      if (!ls) return;
      try {
        await navigator.clipboard.writeText(ls.url);
        setToast('登录链接已复制');
      } catch (e) {
        setToast('复制失败，请手动选中链接复制', true);
      }
      return;
    }
    if (act === 'cancel-login') {
      const ls = loginState[provider];
      if (ls && ls.timer) clearInterval(ls.timer);
      delete loginState[provider];
      if (provider === 'trae-cn') {
        api('/api/trae-cn/login/cancel', { method: 'POST', body: JSON.stringify({ loginId: ls && ls.loginId ? ls.loginId : '' }) }).catch(() => {});
      }
      render();
      return;
    }
    if (act === 'submit-callback') {
      const ls = loginState[provider];
      if (!ls) return;
      const url = String(ls.paste || '').trim();
      if (!url) {
        setToast('请粘贴登录后浏览器地址栏里的完整链接', true);
        return;
      }
      await runAction(provider, async () => {
        const r = await api('/api/trae-cn/login/callback', { method: 'POST', body: JSON.stringify({ loginId: ls.loginId, callbackUrl: url }) });
        if (!r || !r.ok) throw new Error((r && r.error) || '回调处理失败');
        if (ls.timer) clearInterval(ls.timer);
        delete loginState[provider];
        await refreshStatus({ skipRender: true });
        await refreshCredits(provider, true);
        setToast('登录成功' + (r.account && r.account.name ? '：' + r.account.name : ''));
      });
      return;
    }
    if (act === 'toggle-models') {
      modelsOpen[provider] = !modelsOpen[provider];
      if (modelsOpen[provider] && !modelsData[provider] && !modelsLoading[provider]) {
        await loadModels(provider);
        return;
      }
      render();
      return;
    }
    if (act === 'reload-models') {
      delete modelsError[provider];
      await loadModels(provider);
      return;
    }
    if (act === 'models-all' || act === 'models-none') {
      const box = document.querySelector('.wkbl-model-list[data-models="' + provider + '"]');
      if (!box) return;
      const all = act === 'models-all';
      box.querySelectorAll('input.wkbl-model-check').forEach((cb) => { cb.checked = all; });
      box.querySelectorAll('.wkbl-model-row').forEach((row) => { row.classList.toggle('off', !all); });
      dirtyProviders.add(provider);
      updateModelCount(provider);
      return;
    }
    if (act === 'models-save') {
      const box = document.querySelector('.wkbl-model-list[data-models="' + provider + '"]');
      const md = modelsData[provider];
      if (!box || !md) return;
      const disabled = [];
      box.querySelectorAll('input.wkbl-model-check').forEach((cb) => {
        if (!cb.checked) disabled.push(cb.getAttribute('data-id'));
      });
      await runAction(provider, async () => {
        await api('/api/disabled-models', { method: 'POST', body: JSON.stringify({ provider, disabled }) });
        md.disabled = disabled;
        dirtyProviders.delete(provider);
        setToast('已保存：启用 ' + (md.models.length - disabled.length) + ' / ' + md.models.length + ' 个模型；重启或 /reload 后生效');
      });
      return;
    }
  }

  function onChange(e) {
    const cb = e.target && e.target.closest ? e.target.closest('input.wkbl-model-check') : null;
    if (!cb) return;
    const provider = cb.getAttribute('data-provider') || activeTab;
    const row = cb.closest('.wkbl-model-row');
    if (row) row.classList.toggle('off', !cb.checked);
    dirtyProviders.add(provider);
    updateModelCount(provider);
  }

  function bindHost(host) {
    if (!host || host.__wkblBound) return;
    host.__wkblBound = true;
    host.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick(e).catch((err) => setToast(String((err && err.message) || err), true));
    });
    host.addEventListener('change', onChange);
    host.addEventListener('input', (e) => {
      const input = e.target && e.target.closest ? e.target.closest('.wkbl-login-paste') : null;
      if (!input) return;
      const ls = loginState[activeTab];
      if (ls) ls.paste = input.value;
    });
  }

  // ------------------------------------------------------ composer account chip
  // A small account selector next to the model pill in the chat composer.
  // It pins the billing account for THIS conversation only (by session id);
  // the sidebar's "当前账号" stays the global default and other conversations
  // keep their own binding.
  const FULL = { 'workbuddy-cn': 'WorkBuddy 国内', 'workbuddy-global': 'WorkBuddy 国际', 'trae-cn': 'Trae 国内' };
  const composer = {
    sessionId: '',
    accounts: {},
    lastProviderId: '',
    labels: [],
    providers: [],
    labelsAt: 0,
    channel: null,
    open: false,
    busy: false,
    menuEl: null,
    chipEl: null,
    fetchedAt: 0,
    loadingSession: false,
  };
  let composerEnsureTimer = null;

  function composerSessionId() {
    try {
      const el = document.querySelector('.s-item.cur[data-session-id]');
      const sid = el && el.getAttribute('data-session-id');
      if (sid && /^[A-Za-z0-9._-]+$/.test(sid)) return sid;
    } catch (e) { /* ignore */ }
    try {
      const m = String(location.pathname || '').match(/\/sessions\/([^/?#]+)/);
      if (m) {
        const sid = decodeURIComponent(m[1]);
        if (/^[A-Za-z0-9._-]+$/.test(sid)) return sid;
      }
    } catch (e) { /* ignore */ }
    return '';
  }

  function modelPillText() {
    const pill = document.querySelector('.composer .model-pill');
    if (!pill) return '';
    const text = (pill.textContent || '').replace(/\s+/g, ' ').trim();
    if (text) return text;
    const aria = pill.getAttribute('aria-label');
    return aria ? String(aria).trim() : '';
  }

  function labelMatches(pillText, label) {
    if (!label || !pillText.startsWith(label)) return false;
    if (pillText.length === label.length) return true;
    const next = pillText.charAt(label.length);
    return next === ' ' || next === '·' || next === '•';
  }

  function kimiPinia() {
    try {
      const el = document.querySelector('#app');
      const app = el && el.__vue_app__;
      return (app && app.config && app.config.globalProperties && app.config.globalProperties.$pinia) || null;
    } catch (e) { return null; }
  }

  function storeActiveModelId() {
    try {
      const pinia = kimiPinia();
      if (!pinia || !pinia._s) return '';
      const ms = pinia._s.get('kimi.models');
      const ss = pinia._s.get('kimi.sessions');
      if (!ms) return '';
      const sid = ss ? ss.activeSessionId : null;
      const sess = sid && Array.isArray(ss.sessions) ? ss.sessions.find((x) => x.id === sid) : null;
      const id = sess && sess.model ? sess.model : (ms.draftModel || ms.defaultModel || '');
      return typeof id === 'string' ? id : '';
    } catch (e) { return ''; }
  }

  function composerActiveProvider() {
    const modelId = storeActiveModelId();
    if (modelId) {
      const prefix = modelId.split('/')[0];
      if (TABS.includes(prefix)) return prefix;
    }
    const label = modelPillText();
    if (label && composer.labels.length) {
      const candidates = composer.labels.filter((x) => labelMatches(label, x.label));
      if (candidates.length) {
        if (composer.lastProviderId && candidates.some((c) => c.providerId === composer.lastProviderId)) return composer.lastProviderId;
        const uniq = [...new Set(candidates.map((c) => c.providerId))];
        if (uniq.length === 1) return uniq[0];
      }
    }
    return composer.lastProviderId || '';
  }

  const appModelBridge = { actions: null, loading: null };

  function appChunkCandidates() {
    const urls = [];
    const add = (raw) => {
      try {
        const u = new URL(raw, location.href).href;
        if (!urls.includes(u)) urls.push(u);
      } catch (e) { /* ignore invalid */ }
    };
    try {
      for (const link of document.querySelectorAll('link[rel="modulepreload"][href]')) {
        const href = link.getAttribute('href') || '';
        if (/\/assets\/CreateDecisionCard[^/]*\.js(?:[?#]|$)/.test(href)) add(link.href || href);
      }
    } catch (e) { /* ignore */ }
    try {
      for (const entry of performance.getEntriesByType('resource')) {
        if (/\/assets\/CreateDecisionCard[^/]*\.js(?:[?#]|$)/.test(entry.name)) add(entry.name);
      }
    } catch (e) { /* ignore */ }
    return urls;
  }

  function pickModelActions(api) {
    if (!api || typeof api !== 'object' || typeof api.setSessionModel !== 'function') return null;
    return { setSessionModel: api.setSessionModel.bind(api) };
  }

  function extractAppModelActions(mod) {
    if (!mod) return null;
    for (const fn of Object.values(mod)) {
      if (typeof fn !== 'function') continue;
      let src = '';
      try { src = Function.prototype.toString.call(fn); } catch (e) { continue; }
      if (!src || src.length > 250000 || !src.includes('setSessionModel:')) continue;
      if (!src.includes('selectModel:') && !src.includes('useKimiWebClient') && !src.includes('setModel:')) continue;
      try {
        const actions = pickModelActions(fn());
        if (actions) return actions;
      } catch (e) { /* not this export */ }
    }
    for (const name of ['d_', 'e2', 'Er']) {
      const fn = mod[name];
      if (typeof fn !== 'function') continue;
      try {
        const actions = pickModelActions(fn());
        if (actions) return actions;
      } catch (e) { /* ignore */ }
    }
    return null;
  }

  async function loadAppModelActions() {
    if (appModelBridge.actions) return appModelBridge.actions;
    if (appModelBridge.loading) return appModelBridge.loading;
    appModelBridge.loading = (async () => {
      for (const url of appChunkCandidates()) {
        try {
          const mod = await import(url);
          const actions = extractAppModelActions(mod);
          if (actions) {
            appModelBridge.actions = actions;
            return actions;
          }
        } catch (e) { /* try the next candidate chunk */ }
      }
      return null;
    })();
    try { return await appModelBridge.loading; } finally { appModelBridge.loading = null; }
  }

  async function applyModelByStore(providerId) {
    const pinia = kimiPinia();
    if (!pinia || !pinia._s) return false;
    const modelsStore = pinia._s.get('kimi.models');
    const sessionsStore = pinia._s.get('kimi.sessions');
    const modeStore = pinia._s.get('kimi.mode');
    if (!modelsStore) return false;
    const activeModels = Array.isArray(modelsStore.activeModels) ? modelsStore.activeModels : [];
    const candidates = activeModels.filter((m) => m && (m.provider === providerId || String(m.id || '').startsWith(providerId + '/')));
    if (!candidates.length) return false;
    const recent = Array.isArray(modelsStore.recentModelIds) ? modelsStore.recentModelIds : [];
    const recentId = recent.find((id) => typeof id === 'string' && id.startsWith(providerId + '/'));
    const pick = candidates.find((m) => m.id === recentId) || candidates[0];
    const targetId = pick.id;
    if (!targetId) return false;
    const sid = sessionsStore ? sessionsStore.activeSessionId : null;
    const session = sid && sessionsStore && Array.isArray(sessionsStore.sessions) ? sessionsStore.sessions.find((x) => x.id === sid) : null;
    const previousId = session && session.model ? session.model : (modelsStore.draftModel || modelsStore.defaultModel || '');

    if (session) {
      // Existing conversation: the app's own setSessionModel updates the local
      // store AND persists agent_config.model through POST /sessions/<id>/profile.
      // Without that write the daemon keeps the old provider and the next
      // session sync flips both the model and the account chip back.
      const actions = await loadAppModelActions();
      if (!actions) return false;
      let persisted = false;
      try { persisted = await actions.setSessionModel(sid, targetId); } catch (e) { persisted = false; }
      if (!persisted) return false;
      try { if (typeof modelsStore.noteRecentModel === 'function') modelsStore.noteRecentModel(targetId, previousId); } catch (e) { /* ignore */ }
      return true;
    }

    let applied = false;
    try {
      if (typeof modelsStore.setDraftModel === 'function') {
        modelsStore.setDraftModel(targetId);
        applied = true;
      }
    } catch (e) { applied = false; }
    if (!applied) return false;
    try {
      if (modeStore) {
        const efforts = Array.isArray(pick.supportEfforts) ? pick.supportEfforts : [];
        const cur = modeStore.thinking;
        if (efforts.length && cur !== undefined && !efforts.includes(cur)) {
          const def = pick.defaultEffort && efforts.includes(pick.defaultEffort) ? pick.defaultEffort : efforts[Math.floor(efforts.length / 2)];
          modeStore.thinking = def;
          if (sid && modeStore.thinkingBySession && typeof modeStore.thinkingBySession === 'object') {
            modeStore.thinkingBySession = { ...modeStore.thinkingBySession, [sid]: def };
          }
        }
      }
    } catch (e) { /* best effort */ }
    try { if (typeof modelsStore.noteRecentModel === 'function') modelsStore.noteRecentModel(targetId, previousId); } catch (e) { /* ignore */ }
    return true;
  }

  function providerAccounts(providerId) {
    const p = status && status.providers ? status.providers[providerId] : null;
    return p && Array.isArray(p.accounts) ? p.accounts : [];
  }

  function chipState() {
    const pid = composerActiveProvider();
    if (!pid) return { pid: '', text: '选择账号', bad: false, bound: false, title: '为当前对话选择要使用的账号' };
    const bound = composer.accounts[pid] || '';
    const accounts = providerAccounts(pid);
    if (bound) {
      const acc = accounts.find((a) => a.id === bound);
      if (!acc) return { pid, text: '账号已失效', bad: true, bound: true, title: '本会话绑定的账号已不存在，请点击重新选择账号' };
      const cr = creditOf(pid, bound);
      if (cr && cr.authExpired) return { pid, text: (acc.name || '账号') + '（失效）', bad: true, bound: true, title: '本会话绑定的账号登录已失效，请点击改选其它账号或重新登录' };
      return { pid, text: acc.name || '账号', bad: false, bound: true, title: (FULL[pid] || pid) + ' · 本会话绑定账号：' + (acc.name || acc.id) + '（点击更换）' };
    }
    const def = accounts.find((a) => a.selected === true);
    return {
      pid,
      text: def ? (def.name || '默认') : '选择账号',
      bad: false,
      bound: false,
      title: (FULL[pid] || pid) + ' · 跟随默认账号' + (def ? '：' + (def.name || def.id) : '') + '（点击为本会话指定账号）',
    };
  }

  function paintComposerChip() {
    const chip = composer.chipEl && composer.chipEl.isConnected ? composer.chipEl : document.getElementById('wkbl-composer-acct');
    if (!chip) return;
    composer.chipEl = chip;
    const st = chipState();
    const btn = chip.querySelector('button');
    const nameEl = chip.querySelector('.wkbl-cacct-name');
    if (nameEl && nameEl.textContent !== st.text) nameEl.textContent = st.text;
    if (btn && btn.title !== (st.title || '')) btn.title = st.title || '';
    chip.classList.toggle('wkbl-cacct-bad', !!st.bad);
    chip.classList.toggle('wkbl-cacct-bound', !!st.bound);
    chip.classList.toggle('wkbl-cacct-open', !!composer.open);
  }

  function ensureComposerChip() {
    let chip = document.getElementById('wkbl-composer-acct');
    const pill = document.querySelector('.composer .model-pill');
    if (!pill) {
      if (chip) chip.remove();
      composer.chipEl = null;
      return;
    }
    if (!chip || chip.parentElement !== pill.parentElement || chip.nextElementSibling !== pill) {
      if (chip) chip.remove();
      chip = document.createElement('div');
      chip.id = 'wkbl-composer-acct';
      chip.className = 'wkbl-cacct';
      chip.innerHTML = '<button class="wkbl-cacct-btn" type="button" aria-haspopup="menu"><span class="wkbl-cacct-name"></span><span class="wkbl-cacct-chev">\u25be</span></button>';
      pill.parentElement.insertBefore(chip, pill);
    }
    composer.chipEl = chip;
    paintComposerChip();
  }

  function scheduleComposerEnsure() {
    if (composerEnsureTimer) return;
    composerEnsureTimer = setTimeout(() => {
      composerEnsureTimer = null;
      ensureComposerChip();
    }, 200);
  }

  function closeComposerMenu() {
    if (!composer.open && !composer.menuEl) return;
    composer.open = false;
    if (composer.menuEl) { composer.menuEl.remove(); composer.menuEl = null; }
    composer.menuHtml = '';
    paintComposerChip();
  }

  function openComposerMenu() {
    ensureComposerChip();
    if (!composer.chipEl) return;
    composer.open = true;
    renderComposerMenu();
    paintComposerChip();
    refreshComposerSession(true).catch(() => {});
    for (const id of TABS) refreshCredits(id).catch(() => {});
  }

  function toggleComposerMenu() {
    if (composer.open) closeComposerMenu(); else openComposerMenu();
  }

  function composerItemHtml(pid, account, selected) {
    const cr = creditOf(pid, account.id);
    let extra = '';
    if (cr && cr.authExpired) extra += '<span class="wkbl-cacct-tag bad">登录失效</span>';
    else if (exhaustedFreeFor(pid, account.id).length) extra += '<span class="wkbl-cacct-tag bad">免额用尽</span>';
    if (cr && !cr.error) extra += '<span class="wkbl-cacct-credit">' + fmtCredits(cr.total) + ' 分</span>';
    return '<button class="wkbl-cacct-item' + (selected ? ' is-on' : '') + (cr && cr.authExpired ? ' is-dead' : '') + '" type="button" data-cacct-pid="' + esc(pid) + '" data-cacct-id="' + esc(account.id) + '">' +
      '<span class="wkbl-cacct-item-name">' + esc(account.name || account.id) + '</span>' + extra +
      '<span class="wkbl-cacct-check">' + (selected ? '\u2713' : '') + '</span></button>';
  }

  function renderComposerMenu() {
    if (!composer.open || !composer.chipEl) return;
    const rect = composer.chipEl.getBoundingClientRect();
    let menu = composer.menuEl;
    if (!menu || !menu.isConnected) {
      menu = document.createElement('div');
      menu.className = 'wkbl-cacct-menu';
      menu.setAttribute('role', 'menu');
      document.body.appendChild(menu);
      composer.menuEl = menu;
      composer.menuHtml = '';
    }
    const width = Math.max(260, Math.min(360, window.innerWidth - 24));
    menu.style.width = width + 'px';
    menu.style.left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.left)) + 'px';
    menu.style.bottom = Math.max(8, window.innerHeight - rect.top + 6) + 'px';
    const active = composerActiveProvider();
    let html = '<div class="wkbl-cacct-menu-head">本会话使用账号</div>';
    for (const pid of TABS) {
      const accounts = providerAccounts(pid);
      const bound = composer.accounts[pid] || '';
      const def = accounts.find((a) => a.selected === true);
      html += '<div class="wkbl-cacct-group"><div class="wkbl-cacct-group-title">' + esc(FULL[pid] || pid) +
        (pid === active ? '<span class="wkbl-cacct-cur">当前模型</span>' : '') + '</div>';
      html += '<button class="wkbl-cacct-item wkbl-cacct-default' + (!bound ? ' is-on' : '') + '" type="button" data-cacct-pid="' + esc(pid) + '" data-cacct-id="">' +
        '<span class="wkbl-cacct-item-name">跟随默认' + (def ? '（' + esc(def.name || def.id) + '）' : '') + '</span>' +
        '<span class="wkbl-cacct-check">' + (!bound ? '\u2713' : '') + '</span></button>';
      if (accounts.length === 0) html += '<div class="wkbl-cacct-empty">暂无账号</div>';
      for (const a of accounts) html += composerItemHtml(pid, a, bound === a.id);
      html += '</div>';
    }
    if (composer.menuHtml !== html) {
      const scrollTop = menu.scrollTop;
      menu.innerHTML = html;
      composer.menuHtml = html;
      menu.scrollTop = scrollTop;
    }
  }

  function providerLabelOf(providerId) {
    const hit = (composer.providers || []).find((p) => p.id === providerId);
    return (hit && hit.label) || FULL[providerId] || providerId;
  }

  async function switchModelProvider(providerId) {
    const label = providerLabelOf(providerId);
    if (composerActiveProvider() === providerId) return true;
    if (await applyModelByStore(providerId)) {
      await new Promise((r) => setTimeout(r, 120));
      paintComposerChip();
      return true;
    }
    const pill = document.querySelector('.composer .model-pill');
    if (!pill) return false;
    const before = modelPillText();
    if (composer.labels.length && composer.labels.some((x) => x.providerId === providerId && labelMatches(before, x.label))) return true;
    try { pill.click(); } catch (e) { return false; }
    const cmd = {
      id: 'cmd_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      type: 'select-provider',
      providerId,
      providerLabel: label,
    };
    const payload = JSON.stringify(cmd);
    try { localStorage.setItem('wkbl.overlay.cmd', payload); } catch (e) { /* ignore */ }
    if (composer.channel) { try { composer.channel.postMessage(cmd); } catch (e) { /* ignore */ } }
    const resultKey = 'wkbl.overlay.result';
    const end = Date.now() + 3000;
    while (Date.now() < end) {
      await new Promise((r) => setTimeout(r, 100));
      let res = null;
      try {
        const raw = localStorage.getItem(resultKey);
        if (raw) res = JSON.parse(raw);
      } catch (e) { /* ignore */ }
      if (res && res.id === cmd.id) {
        try { localStorage.removeItem(resultKey); } catch (e) { /* ignore */ }
        if (res.ok) {
          await new Promise((r) => setTimeout(r, 180));
          paintComposerChip();
          return true;
        }
        return false;
      }
      const now = modelPillText();
      if (now && now !== before && composer.labels.some((x) => x.providerId === providerId && labelMatches(now, x.label))) {
        paintComposerChip();
        return true;
      }
    }
    return false;
  }

  async function selectComposerAccount(providerId, accountId) {
    const sid = composerSessionId();
    if (composer.busy) return;
    if (accountId) {
      const acc = providerAccounts(providerId).find((a) => a.id === accountId);
      const cr = creditOf(providerId, accountId);
      if (cr && cr.authExpired) { setToast('该账号登录已失效，请重新登录或选择其它账号', true); return; }
      if (!acc) { setToast('账号不存在或已移除', true); return; }
    }
    const prevProvider = composerActiveProvider();
    composer.busy = true;
    try {
      if (accountId && providerId !== prevProvider) {
        const switched = await switchModelProvider(providerId);
        if (!switched) {
          setToast((FULL[providerId] || providerId) + ' 模型切换失败，请手动把模型切到该平台后重试', true);
          return;
        }
      }
      const r = await api('/api/session-account', { method: 'POST', body: JSON.stringify({ sessionId: sid, provider: providerId, accountId: accountId || '' }) });
      if (sid) {
        composer.sessionId = sid;
        composer.accounts = (r && r.accounts) || {};
      } else {
        composer.sessionId = '';
        composer.accounts = (r && r.pending && r.pending.accounts) || {};
      }
      composer.fetchedAt = Date.now();
      closeComposerMenu();
      paintComposerChip();
      if (accountId) {
        const acc = providerAccounts(providerId).find((a) => a.id === accountId);
        const nm = acc ? (acc.name || acc.id) : accountId.slice(0, 8);
        setToast((FULL[providerId] || providerId) + (sid ? ' 本会话使用：' : ' 新会话将使用：') + nm);
      } else {
        setToast((FULL[providerId] || providerId) + ' 本会话跟随默认账号');
      }
    } catch (e) {
      setToast(String((e && e.message) || e), true);
    } finally {
      composer.busy = false;
    }
  }

  async function refreshComposerSession(force) {
    const sid = composerSessionId();
    if (composer.loadingSession) return;
    if (!force && sid === composer.sessionId && Date.now() - composer.fetchedAt < 8000) return;
    composer.loadingSession = true;
    try {
      if (!sid) {
        // Brand-new conversation: no session id yet. Show (and edit) the
        // pending selection that the first request of the new session inherits.
        const r = await api('/api/session-account');
        if (composerSessionId()) return;
        composer.sessionId = '';
        composer.accounts = (r && r.pending && r.pending.accounts) || {};
        composer.lastProviderId = '';
        composer.fetchedAt = Date.now();
        paintComposerChip();
        if (composer.open) renderComposerMenu();
        return;
      }
      const r = await api('/api/session-account?sessionId=' + encodeURIComponent(sid));
      if (composerSessionId() !== sid) return;
      composer.sessionId = sid;
      composer.accounts = (r && r.accounts) || {};
      composer.lastProviderId = (r && r.lastProviderId) || '';
      composer.fetchedAt = Date.now();
      paintComposerChip();
      if (composer.open) renderComposerMenu();
    } catch (e) { /* bridge offline etc. */ } finally {
      composer.loadingSession = false;
    }
  }

  async function ensureComposerLabels() {
    if (composer.labels.length && Date.now() - composer.labelsAt < 5 * 60 * 1000) return;
    try {
      const r = await api('/api/model-labels');
      if (r && Array.isArray(r.labels)) {
        composer.labels = r.labels;
        composer.providers = Array.isArray(r.providers) ? r.providers : [];
        composer.labelsAt = Date.now();
      }
    } catch (e) { /* ignore */ }
  }

  function composerTick() {
    if (document.visibilityState === 'hidden') return;
    ensureComposerChip();
    const sid = composerSessionId();
    if (sid !== composer.sessionId || Date.now() - composer.fetchedAt > 8000) {
      refreshComposerSession(false).catch(() => {});
    }
    if (composer.labels.length === 0 || Date.now() - composer.labelsAt > 5 * 60 * 1000) {
      ensureComposerLabels().then(() => paintComposerChip()).catch(() => {});
    }
    paintComposerChip();
  }

  function initComposer() {
    // Capture-phase pointerdown: the React composer can re-render its own
    // nodes between mousedown and click, which swallows click events aimed at
    // injected controls. Acting on pointerdown (and stopping propagation so
    // the app does not steal the gesture) makes chip/menu clicks reliable.
    document.addEventListener('pointerdown', (e) => {
      const target = e.target;
      if (!target || !target.closest) {
        if (composer.open) closeComposerMenu();
        return;
      }
      const item = target.closest('.wkbl-cacct-item');
      if (item) {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        selectComposerAccount(item.getAttribute('data-cacct-pid') || '', item.getAttribute('data-cacct-id') || '').catch(() => {});
        return;
      }
      if (target.closest('.wkbl-cacct-btn')) {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        toggleComposerMenu();
        return;
      }
      if (composer.open || composer.menuEl) {
        if (composer.menuEl && composer.menuEl.contains(target)) return;
        if (composer.chipEl && composer.chipEl.contains(target)) return;
        closeComposerMenu();
      }
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && composer.open) closeComposerMenu();
    });
    try { composer.channel = new BroadcastChannel('wkbl-overlay'); } catch (e) { /* optional */ }
    const observer = new MutationObserver(() => { scheduleComposerEnsure(); });
    if (document.body) observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', () => { if (composer.open) renderComposerMenu(); });
    window.addEventListener('scroll', () => { if (composer.open) renderComposerMenu(); }, true);
    composerTick();
    ensureComposerLabels().then(() => { paintComposerChip(); }).catch(() => {});
    refreshComposerSession(true).catch(() => {});
    setInterval(composerTick, 1500);
  }

  function canAutoRender() {
    return openMenu === null && dirtyProviders.size === 0;
  }

  async function poll() {
    if (loading) return;
    loading = true;
    try {
      await refreshStatus({ skipRender: !canAutoRender() });
      if (online) {
        await Promise.all([
          refreshAllCredits(false).catch(() => {}),
          refreshCheckin(false).catch(() => {}),
        ]);
      }
      refreshComposerSession(false).catch(() => {});
      paintComposerChip();
    } finally {
      loading = false;
    }
  }

  let pollTimer = null;
  function schedulePoll() {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (document.visibilityState !== 'hidden') poll().catch(() => {});
      schedulePoll();
    }, online ? 10000 : 2000);
  }

  if (!started) {
    started = true;
    syncDock();
    initComposer();
    document.addEventListener('click', (e) => {
      if (openMenu === null) return;
      const host = document.getElementById('wkbl-panel-host');
      if (host && e.target && host.contains(e.target)) return;
      openMenu = null;
      render();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'hidden') poll().catch(() => {});
    });
    poll().catch(() => {});
    schedulePoll();
  }
})();
