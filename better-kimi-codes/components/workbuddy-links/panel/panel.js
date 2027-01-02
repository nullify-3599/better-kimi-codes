(() => {
  if (window.__wkblPanelStarted) return;
  window.__wkblPanelStarted = true;

  const BASE = 'http://127.0.0.1:18931';
  const IMAGE_TAB = 'image';
  const FALLBACK_PLATFORMS = [
    { id: 'workbuddy', label: 'WorkBuddy', channels: ['workbuddy-cn', 'workbuddy-global'] },
    { id: 'trae', label: 'Trae', channels: ['trae-cn'] },
    { id: 'opencode', label: 'OpenCode', channels: ['opencode', 'opencode-go'] },
    { id: 'amd', label: 'AMD Token Factory', channels: ['amd'] },
    { id: IMAGE_TAB, label: '生图', channels: [IMAGE_TAB] },
  ];
  const ALL_CHANNELS = FALLBACK_PLATFORMS.flatMap((p) => p.channels).filter((id) => id !== IMAGE_TAB);
  const SHORT = { 'workbuddy-cn': '国内', 'workbuddy-global': '国际', 'trae-cn': 'Trae', opencode: 'OpenCode', 'opencode-go': 'Go', amd: 'AMD', image: '生图' };
  const FULL = {
    'workbuddy-cn': 'WorkBuddy 国内', 'workbuddy-global': 'WorkBuddy 国际', 'trae-cn': 'Trae 国内',
    opencode: 'OpenCode', 'opencode-go': 'OpenCode Go', amd: 'AMD Token Factory', image: '生图',
  };

  const IC_PATHS = {
    close: '<path d="M18 6 6 18M6 6l12 12"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
    'chevron-down': '<path d="m6 9 6 6 6-6"/>',
    'chevron-up': '<path d="m18 15-6-6-6 6"/>',
    'chevron-right': '<path d="m9 18 6-6-6-6"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
  };
  function ic(name, size) {
    const p = IC_PATHS[name] || '';
    const sz = size || 14;
    return '<svg class="bkc-ic" viewBox="0 0 24 24" width="' + sz + '" height="' + sz + '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  }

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
  let platforms = FALLBACK_PLATFORMS;
  const allChannels = () => platforms.flatMap((p) => p.channels).filter((id) => id !== IMAGE_TAB);
  const channelPref = readPref('wkbl.tab', '');
  let activeTab = (ALL_CHANNELS.includes(channelPref) || channelPref === IMAGE_TAB) ? channelPref : ALL_CHANNELS[0];
  let activePlatform = (FALLBACK_PLATFORMS.find((p) => p.channels.includes(activeTab)) || FALLBACK_PLATFORMS[0]).id;
  let collapsed = readPref('wkbl.collapsed', '1') === '1';
  let openMenu = null;
  let ctxOpen = null;
  let platformOpen = false;
  let exhaustedSig = '';
  let actionsOpen = '';
  let keyOpen = '';
  const keyDrafts = {};
  const modelsQuery = {};
  const viewAccount = {};
  function viewedAccount(providerId, accounts) {
    const list = accounts || providerAccounts(providerId);
    let wanted = viewAccount[providerId];
    if (wanted === undefined) wanted = readPref('wkbl.view.' + providerId, '');
    if (wanted) {
      const hit = list.find((a) => a.id === wanted);
      if (hit) return hit;
    }
    return list.find((a) => a.selected === true) || list[0] || null;
  }
  function setViewedAccount(providerId, accountId) {
    viewAccount[providerId] = accountId || '';
    writePref('wkbl.view.' + providerId, accountId || '');
  }
  const loginState = {};
  const modelsOpen = {};
  const modelsData = {};
  const modelsLoading = {};
  const modelsError = {};
  const dirtyProviders = new Set();
  const busy = new Set();
  const noticeSeen = new Map();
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
  let imageData = null;
  let imageLoading = false;
  let imageError = '';
  let imageSaving = '';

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
    if (a && typeof a.keyState === 'string') {
      if (a.keyState === 'ok') return { cls: 'ok', text: '有效' };
      if (a.keyState === 'expired') return { cls: 'bad', text: '密钥已过期' };
      if (a.keyState === 'missing') return { cls: 'muted', text: '未登录' };
      if (a.keyState === 'error') return { cls: 'warn', text: '校验失败' };
    }
    const cr = creditOf(providerId, a.id);
    if (cr && cr.authExpired) return { cls: 'bad', text: '登录失效' };
    return accountState(a);
  }
  function accountSignalHtml(st, title, cls) {
    return '<span class="wkbl-signal ' + (cls || st.cls) + '" title="' + esc(title || st.text || '') + '"></span>';
  }
  function authExpiredHint(kind, error) {
    const lead = kind === 'trae'
      ? '该账号登录已失效：用「无痕登录」重新登录它（或在 Trae IDE 重新登录后点「检测登录」）。'
      : kind === 'opencode'
        ? '该渠道的 API Key 已过期：请到 OpenCode Console 新建 Key，然后在「账号与模型操作」点「更新密钥」填入。'
        : '该账号登录已失效，请重新登录。';
    return error ? lead + '\n' + error : lead;
  }
  function multiplierLabel(model) {
    const v = model && model.creditMultiplier;
    if (typeof v !== 'number' || !Number.isFinite(v)) return '';
    if (v === 0) return 'FREE';
    return v.toFixed(2) + '×';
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
  function fmtContextSize(n) {
    n = Number(n);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n >= 1000000) return Number((n / 1000000).toFixed(2)) + 'M';
    if (n >= 1000) return Math.round(n / 1000) + 'K';
    return String(n);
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
  function removeToastNow(el) {
    if (!el) return;
    if (el._wkblTimer) clearTimeout(el._wkblTimer);
    if (el._wkblHideTimer) clearTimeout(el._wkblHideTimer);
    el._wkblTimer = null;
    el._wkblHideTimer = null;
    if (el.parentNode) el.parentNode.removeChild(el);
    const stack = document.getElementById('wkbl-toast-stack');
    if (stack && !stack.children.length && stack.parentNode) stack.parentNode.removeChild(stack);
  }

  function dismissToast(el) {
    if (!el || el.classList.contains('is-out')) return;
    if (el._wkblTimer) { clearTimeout(el._wkblTimer); el._wkblTimer = null; }
    el.classList.remove('is-in');
    el.classList.add('is-out');
    el._wkblHideTimer = setTimeout(() => removeToastNow(el), 180);
  }

  function setToast(text, error) {
    const value = String(text || '').trim();
    if (!value) return;
    let stack = document.getElementById('wkbl-toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'wkbl-toast-stack';
      document.body.appendChild(stack);
    }
    for (const item of Array.from(stack.children)) {
      if (item._wkblTimer && !item.classList.contains('is-out') && item.textContent === value) {
        clearTimeout(item._wkblTimer);
        item._wkblTimer = setTimeout(() => dismissToast(item), error ? 5000 : 3200);
        return;
      }
    }
    while (stack.children.length >= 3) removeToastNow(stack.firstElementChild);
    const el = document.createElement('div');
    el.className = 'wkbl-toast-float' + (error ? ' error' : '');
    el.setAttribute('role', 'status');
    el.title = '点击关闭';
    el.textContent = value;
    el.addEventListener('click', () => dismissToast(el));
    stack.appendChild(el);
    void el.offsetWidth;
    el.classList.add('is-in');
    el._wkblTimer = setTimeout(() => dismissToast(el), error ? 5000 : 3200);
  }

  function notifyOnce(key, text, error, cooldownMs) {
    const now = Date.now();
    const prev = noticeSeen.get(key);
    if (prev && prev.text === text && now - prev.at < (cooldownMs || 60000)) return;
    if (noticeSeen.size > 200) noticeSeen.clear();
    noticeSeen.set(key, { text, at: now });
    setToast(text, error);
  }

  function syncPanelNotices() {
    if (!online || !status || collapsed || document.visibilityState === 'hidden') return;
    const id = activeTab;
    const p = status.providers ? status.providers[id] : null;
    if (!id || !p) return;
    const kind = kindOf(id);
    const accounts = p.accounts || [];
    const viewed = viewedAccount(id, accounts);
    const curId = viewed ? viewed.id : '';
    if (kind === 'opencode') {
      if (accounts.length === 0) {
        notifyOnce('op-nologin:' + id, '未检测到登录：在 opencode 中登录后点「检测登录」，或点「更新密钥」填入 API Key。', false, 120000);
      } else {
        const cur = creditOf(id, 'default');
        if (cur && cur.authExpired) {
          notifyOnce('op-auth:' + id, 'API Key 已过期：请到 OpenCode Console 的 API keys 页面新建 Key，再点「更新密钥」粘贴保存。', true, 120000);
        } else if (cur && cur.error) {
          notifyOnce('op-err:' + id, '校验失败：' + cur.error, true, 60000);
        } else if (creditsError[id]) {
          notifyOnce('op-cerr:' + id, '额度读取失败：' + creditsError[id], true, 60000);
        }
      }
    } else if (viewed) {
      const cur = creditOf(id, viewed.id);
      if (cur && cur.authExpired) {
        const msg = (kind === 'trae' ? '登录已失效：请用「无痕登录」重新登录该账号' : '登录已失效：请重新登录该账号')
          + '（' + (viewed.name || viewed.id) + '）；实际使用账号请在输入框旁账号胶囊中切换。';
        notifyOnce('auth:' + id + ':' + curId, msg, true, 120000);
      } else if (creditsError[id]) {
        notifyOnce('cr-cerr:' + id, '积分读取失败：' + creditsError[id], true, 60000);
      }
    }
    if (p.catalog && p.catalog.error) {
      notifyOnce('cat:' + id, '模型目录：' + p.catalog.error, true, 60000);
    }
    const md = modelsData[id];
    if (modelsError[id]) {
      notifyOnce('merr:' + id, '模型列表加载失败：' + modelsError[id], true, 60000);
    }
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

  function exhaustedLabelSet() {
    const out = [];
    const labelOf = (providerId, modelId) => {
      const hit = (composer.labels || []).find((x) => x.providerId === providerId && x.modelId === modelId);
      if (hit && hit.label) return hit.label;
      const md = modelsData[providerId];
      if (md && Array.isArray(md.models)) {
        const m = md.models.find((x) => x.id === modelId);
        if (m) {
          const label = multiplierLabel(m);
          return (m.name || m.id) + (label ? ' \u00b7 ' + label : '');
        }
      }
      return '';
    };
    const providers = (status && status.providers) || {};
    for (const pid of Object.keys(providers)) {
      // 只按本会话实际会使用的账号判断，避免其它账号的免额用尽误标当前模型。
      const aid = effectiveAccountIdOf(pid);
      if (!aid) continue;
      const fq = (providers[pid] && providers[pid].freeQuota) || {};
      const bucket = fq[aid];
      if (!bucket || typeof bucket !== 'object') continue;
      for (const mid of Object.keys(bucket)) {
        const q = freeQuotaEntry(pid, aid, mid);
        if (!q || !q.exhausted) continue;
        const label = labelOf(pid, mid);
        if (!label || out.some((x) => x.label === label)) continue;
        out.push({ label, resetAtMs: q.resetAtMs });
      }
    }
    return out;
  }

  function syncExhaustedLabels() {
    try {
      const payload = JSON.stringify({ at: Date.now(), items: exhaustedLabelSet() });
      if (exhaustedSig === payload) return;
      exhaustedSig = payload;
      localStorage.setItem('wkbl.free.exhausted', payload);
    } catch (e) { /* ignore */ }
  }

  async function refreshStatus(options) {
    const opt = options || {};
    try {
      const s = await api('/api/status');
      if (s && s.providers) {
        status = s;
        if (Array.isArray(s.platforms) && s.platforms.length) platforms = s.platforms;
        const chans = allChannels();
        const hasImagePlatform = platforms.some((p) => p.channels.includes(IMAGE_TAB));
        if (activeTab === IMAGE_TAB) {
          if (!hasImagePlatform) activeTab = chans[0] || activeTab;
        } else if (!chans.includes(activeTab)) {
          activeTab = chans[0] || activeTab;
        }
        const pf = platforms.find((p) => p.channels.includes(activeTab));
        if (pf) activePlatform = pf.id;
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
    syncExhaustedLabels();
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
    await Promise.all(allChannels().map((id) => {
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
    for (const pid of allChannels()) {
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

  function setCollapsed(next) {
    if (collapsed === next) return;
    collapsed = next;
    openMenu = null;
    ctxOpen = null;
    platformOpen = false;
    writePref('wkbl.collapsed', collapsed ? '1' : '0');
    render();
    document.dispatchEvent(new CustomEvent('bkc:dock-toggle', { detail: 'wkbl' }));
    if (!collapsed) {
      document.dispatchEvent(new CustomEvent('bkc:dock-open', { detail: 'wkbl' }));
      refreshAllCredits(false).catch(() => {});
      refreshCheckin().catch(() => {});
    }
  }

  const CK_ICON_ATTRS = 'viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
  const CK_CAL = '<rect x="3.5" y="5" width="17" height="15.5" rx="3.2"/><path d="M8 3.4v3.4M16 3.4v3.4M3.5 9.6h17"/>';
  const CHECKIN_ICONS = {
    idle: '<svg class="wkbl-ck-svg" ' + CK_ICON_ATTRS + '>' + CK_CAL + '<circle cx="12" cy="15.2" r="1.7" fill="currentColor" stroke="none" opacity="0.5"/></svg>',
    busy: '<svg class="wkbl-ck-svg wkbl-ck-spin" ' + CK_ICON_ATTRS + '><circle cx="12" cy="12" r="8" opacity="0.22"/><path d="M12 4a8 8 0 1 1-8 8"/></svg>',
    done: '<svg class="wkbl-ck-svg" ' + CK_ICON_ATTRS + '>' + CK_CAL + '<path d="M12 11.9l1.05 2.25 2.25 1.05-2.25 1.05L12 18.5l-1.05-2.25-2.25-1.05 2.25-1.05z" fill="currentColor" stroke="none"/></svg>',
    partial: '<svg class="wkbl-ck-svg" ' + CK_ICON_ATTRS + '>' + CK_CAL + '<path d="M9.7 15.2h4.6" stroke-width="2"/></svg>',
    fail: '<svg class="wkbl-ck-svg" ' + CK_ICON_ATTRS + '>' + CK_CAL + '<path d="M12 12.8v3.4"/><circle cx="12" cy="18.2" r="0.95" fill="currentColor" stroke="none"/></svg>',
  };
  const CHECKIN_LABELS = { idle: '签到', busy: '签到中', done: '已签到', partial: '部分签到', fail: '签到失败' };
  let lastCheckinVisual = '';

  function syncPanelTop() {
    const host = document.getElementById('wkbl-panel-host');
    if (!host) return;
    const bar = document.querySelector('header.custom-titlebar');
    if (bar) {
      const rect = bar.getBoundingClientRect();
      if (rect.height > 0) {
        // 对齐 Kimi Code 顶部标题栏下沿的横线，避免侧板上端越过该线。
        host.style.top = Math.max(0, Math.round(rect.bottom)) + 'px';
        return;
      }
    }
    host.style.top = '';
  }

  function syncDock() {
    document.documentElement.classList.toggle('wkbl-dock-open', !collapsed);
    const host = document.getElementById('wkbl-panel-host');
    if (host) host.classList.add('bkc-skin');
    if (host) {
      host.classList.toggle('wkbl-collapsed', collapsed);
      host.setAttribute('aria-hidden', collapsed ? 'true' : 'false');
      syncPanelTop();
    }
    const oldHandle = document.getElementById('wkbl-dock-handle');
    if (oldHandle) oldHandle.remove();
    const oldToggle = document.getElementById('wkbl-dock-toggle');
    if (oldToggle) oldToggle.remove();
    const oldChToggle = document.getElementById('wkbl-ch-toggle');
    if (oldChToggle) oldChToggle.remove();
  }

  function headerSummary() {
    if (!status) return '';
    if (activeTab === IMAGE_TAB) return '\u751f\u56fe \u00b7 \u6a21\u578b\u9009\u62e9';
    const p = (status.providers || {})[activeTab];
    const accounts = (p && p.accounts) || [];
    const cur = accounts.find((a) => a.selected === true) || accounts[0];
    if (cur && typeof cur.keyState === 'string') {
      const text = cur.keyState === 'ok' ? '\u5df2\u8fde\u63a5' : cur.keyState === 'expired' ? '\u5bc6\u94a5\u5df2\u8fc7\u671f' : cur.keyState === 'missing' ? '\u672a\u767b\u5f55' : '\u6821\u9a8c\u5931\u8d25';
      return SHORT[activeTab] + ' \u00b7 ' + text;
    }
    return SHORT[activeTab] + ' \u00b7 ' + (cur ? (cur.name || cur.id) : '\u672a\u767b\u5f55');
  }

  function headerHtml() {
    const checkinBusy = checkinRunning || !!(checkin && checkin.running);
    const counts = checkinCounts();
    const ckDone = counts.success + counts.already + counts.skip;
    const ckState = checkinBusy ? 'busy'
      : counts.total === 0 ? 'idle'
        : counts.fail === 0 ? 'done'
          : ckDone > 0 ? 'partial' : 'fail';
    const ckAnim = lastCheckinVisual && lastCheckinVisual !== ckState ? ' wkbl-ck-enter' : '';
    lastCheckinVisual = ckState;
    let checkinTitle = '今日自动签到（点击立即检查）';
    if (checkinBusy) checkinTitle = '正在签到…';
    else if (counts.fail > 0) checkinTitle = '今日签到：成功 ' + (counts.success + counts.already) + '，失败 ' + counts.fail + '（点击重试）';
    else if (counts.total > 0) checkinTitle = '今日签到：已完成 ' + ckDone + ' / ' + counts.total + '（点击重新检查）';
    let html = '<div class="wkbl-head">' +
      '<span class="wkbl-title">平台聚合</span>' +
      '<span class="wkbl-grow"></span>' +
      '<button class="wkbl-checkin-btn is-' + ckState + ckAnim + '" type="button" data-act="checkin" title="' + esc(checkinTitle) + '" aria-label="' + esc(checkinTitle) + '"' + (checkinBusy ? ' disabled' : '') + '>' + CHECKIN_ICONS[ckState] + '<span class="wkbl-ck-label">' + CHECKIN_LABELS[ckState] + '</span></button>' +
      '<button class="wkbl-icon-btn" type="button" data-act="refresh" title="刷新状态" aria-label="刷新状态">' + ic('refresh', 13) + '</button>' +
      '<button class="wkbl-icon-btn" type="button" data-act="dock-close" title="收起面板" aria-label="收起面板">' + ic('close', 13) + '</button>' +
      '</div>';
    if (collapsed) {
      if (online && status) html += '<div class="wkbl-meta">' + esc(headerSummary()) + '</div>';
      else if (!online) html += '<div class="wkbl-meta">桥未连接</div>';
    }
    return html;
  }

  function platformTabsHtml() {
    const cur = platforms.find((p) => p.id === activePlatform) || platforms[0];
    const items = platforms.map((p) =>
      '<button class="wkbl-platform-item' + (p.id === activePlatform ? ' active' : '') + '" type="button" role="option" aria-selected="' + (p.id === activePlatform) + '" data-act="platform-pick" data-platform="' + esc(p.id) + '">' + esc(p.label) + '</button>'
    ).join('');
    return '<div class="wkbl-platform-row"><span class="wkbl-label">平台</span>' +
      '<div class="wkbl-platform-picker">' +
        '<button class="wkbl-platform-btn" type="button" data-act="platform-toggle" aria-haspopup="listbox" aria-expanded="' + (platformOpen ? 'true' : 'false') + '">' +
          '<span class="wkbl-platform-cur">' + esc(cur ? cur.label : '') + '</span>' +
          '<span class="wkbl-chev">' + ic(platformOpen ? 'chevron-up' : 'chevron-down', 12) + '</span>' +
        '</button>' +
        (platformOpen ? '<div class="wkbl-platform-menu" role="listbox">' + items + '</div>' : '') +
      '</div></div>';
  }

  function channelTabsHtml() {
    const pf = platforms.find((p) => p.id === activePlatform) || platforms[0];
    if (!pf || !Array.isArray(pf.channels) || pf.channels.length <= 1) return '';
    return '<div class="wkbl-subtabs" role="tablist">' + pf.channels.map((id) =>
      '<button class="wkbl-subtab' + (id === activeTab ? ' active' : '') + '" type="button" role="tab" aria-selected="' + (id === activeTab) + '" data-act="tab" data-provider="' + esc(id) + '">' + esc(SHORT[id] || FULL[id] || id) + '</button>'
    ).join('') + '</div>';
  }

  function providerUi(id) {
    const p = status && status.providers ? status.providers[id] : null;
    return (p && p.ui) || {};
  }

  function kindOf(providerId) {
    if (providerId.startsWith('workbuddy')) return 'workbuddy';
    if (providerId === 'trae-cn') return 'trae';
    return 'opencode';
  }

  function filteredModels(id, md) {
    const q = String(modelsQuery[id] || '').trim().toLowerCase();
    if (!md || !Array.isArray(md.models)) return [];
    if (!q) return md.models;
    return md.models.filter((m) => (String(m.id || '') + ' ' + String(m.name || '')).toLowerCase().includes(q));
  }

  function ctxOptionsFor(m, md) {
    const nativeCtx = Math.round(Number(m.contextWindow) || 0);
    const options = [{ value: 200000, label: '200K' }];
    if (nativeCtx > 500000) options.push({ value: 500000, label: '500K' });
    options.push({ value: 0, label: fmtContextSize(nativeCtx) });
    const curBudget = md && md.budgets && typeof md.budgets === 'object' ? (Number(md.budgets[m.id]) || 0) : 0;
    const sel = curBudget > 0 && curBudget < nativeCtx ? curBudget : 0;
    return { options, sel };
  }

  function modelRowHtml(id, kind, m, md, disabledSet, curId) {
    const off = disabledSet.has(m.id);
    const isTrae = id === 'trae-cn';
    const isWorkBuddy = id.startsWith('workbuddy');
    const canExt = isTrae && typeof m.maxContextWindow === 'number' && m.maxContextWindow > (m.contextWindow || 0);
    const extOn = md.extended instanceof Set ? md.extended.has(m.id) : m.extendedContext === true;
    const nativeCtx = Math.round(Number(m.contextWindow) || 0);
    const canBudget = isWorkBuddy && nativeCtx > 200000;
    const label = kind === 'opencode' ? (m.creditMultiplier === 0 ? 'FREE' : '') : multiplierLabel(m);
    const freeQ = m.creditMultiplier === 0 ? freeQuotaEntry(id, curId, m.id) : null;
    const freeExhausted = !!(freeQ && freeQ.exhausted);
    let cls = label === 'FREE' ? 'free' : (label ? 'warn' : '');
    let badgeText = freeExhausted ? 'GONE' : label;
    let badgeTitle = '';
    if (m.creditMultiplier === 0 && freeQ) {
      const reset = freeQ.resetAtMs ? '\uff0c' + fmtReset(freeQ.resetAtMs) + ' \u91cd\u7f6e' : '';
      if (freeQ.exhausted) badgeTitle = '\u514d\u8d39\u989d\u5ea6\u5df2\u7528\u5b8c' + reset;
      else if (freeQ.percent > 0) badgeTitle = '\u514d\u8d39\u989d\u5ea6\u5df2\u7528 ' + Math.round(freeQ.percent) + '%' + reset;
      else badgeTitle = '\u514d\u8d39\u989d\u5ea6\u672a\u4f7f\u7528' + reset;
    }
    let ctxControl = '';
    if (canExt) {
      ctxControl = '<button class="wkbl-ext-toggle' + (extOn ? ' on' : '') + '" type="button" data-act="model-ext-toggle" data-provider="' + id + '" data-id="' + esc(m.id) + '" aria-pressed="' + (extOn ? 'true' : 'false') + '" title="\u6269\u5c55\u4e0a\u4e0b\u6587\uff081M\uff09\uff1a\u5f00\u542f\u540e\u8be5\u6a21\u578b\u6309 1M \u4e0a\u4e0b\u6587\u8fd0\u884c\uff0c\u6d88\u8017\u66f4\u591a\u79ef\u5206">1M</button>';
    } else if (canBudget) {
      const ctx = ctxOptionsFor(m, md);
      const curOpt = ctx.options.find((o) => o.value === ctx.sel) || ctx.options[ctx.options.length - 1];
      const menuOpen = !!(ctxOpen && ctxOpen.provider === id && ctxOpen.modelId === m.id);
      ctxControl = '<button class="wkbl-ctx-btn' + (menuOpen ? ' open' : '') + '" type="button" data-act="ctx-toggle" data-provider="' + id + '" data-id="' + esc(m.id) + '" aria-haspopup="listbox" aria-expanded="' + (menuOpen ? 'true' : 'false') + '" title="\u4e0a\u4e0b\u6587\u6321\u4f4d\uff1a\u9009\u62e9\u8be5\u6a21\u578b\u5728 Kimi Code \u4e2d\u4f7f\u7528\u7684\u4e0a\u4e0b\u6587\u957f\u5ea6">' +
        '<span class="wkbl-ctx-cur">' + esc(curOpt.label) + '</span><span class="wkbl-chev">' + ic(menuOpen ? 'chevron-up' : 'chevron-down', 12) + '</span></button>';
    }
    const badgeHtml = badgeText
      ? '<span class="wkbl-mult' + (cls ? ' ' + cls : '') + '"' + (badgeTitle ? ' title="' + esc(badgeTitle) + '"' : '') + '>' + esc(badgeText) + '</span>'
      : '';
    return '<div class="wkbl-model-row ' + (off ? 'off' : 'on') + (freeExhausted ? ' exhausted' : '') + '" role="button" tabindex="0" data-act="model-toggle" data-provider="' + id + '" data-id="' + esc(m.id) + '" aria-pressed="' + (off ? 'false' : 'true') + '">' +
      '<span class="wkbl-model-name" title="' + esc(m.name || m.id) + '">' + esc(m.name || m.id) + '</span>' +
      ctxControl + badgeHtml + '</div>';
  }

  function modelsHtml(id, kind, catalogModels) {
    const ui = providerUi(id);
    const p0 = status && status.providers ? status.providers[id] : null;
    const curAcct0 = viewedAccount(id, (p0 && p0.accounts) || []);
    const curId = curAcct0 ? curAcct0.id : '';
    const md = modelsData[id];
    const disabledSet = md ? new Set(md.disabled || []) : null;
    const enabled = md ? md.models.filter((m) => !disabledSet.has(m.id)).length : 0;
    let html = '<div class="wkbl-models-head"><button class="wkbl-models-toggle" type="button" data-act="toggle-models" data-provider="' + id + '">' +
      '<span class="wkbl-chev">' + ic(modelsOpen[id] ? 'chevron-down' : 'chevron-right', 12) + '</span><span>' + esc(ui.modelTitle || '\u6a21\u578b\u4e0e\u500d\u7387') +
      (md ? '\uff08\u5df2\u542f\u7528 ' + enabled + ' / ' + md.models.length + '\uff09' : '\uff08' + catalogModels + '\uff09') + '</span>' +
      '</button></div>';
    if (!modelsOpen[id]) return html;
    if (modelsLoading[id]) {
      return html + '<div class="wkbl-model-box"><div class="wkbl-meta">\u52a0\u8f7d\u4e2d\u2026</div></div>';
    }
    if (modelsError[id]) {
      return html + '<div class="wkbl-model-box"><div class="wkbl-btns" style="margin-top:0"><button class="wkbl-btn wkbl-btn-sm" type="button" data-act="reload-models" data-provider="' + id + '">重试加载模型</button></div></div>';
    }
    if (!md) return html;
    if (!md.models.length) {
      return html + '<div class="wkbl-model-box"><div class="wkbl-meta">\u76ee\u5f55\u4e3a\u7a7a</div></div>';
    }
    const visible = filteredModels(id, md);
    const rows = visible.map((m) => modelRowHtml(id, kind, m, md, disabledSet, curId)).join('');
    const query = modelsQuery[id] || '';
    const countText = '\u5df2\u542f\u7528 ' + enabled + ' / ' + md.models.length + (query.trim() ? ' \u00b7 \u663e\u793a ' + visible.length : '');
    const searchHtml = md.models.length > 12
      ? '<div class="wkbl-model-search-row"><input class="wkbl-model-search" type="text" data-provider="' + id + '" value="' + esc(query) + '" placeholder="\u641c\u7d22\u6a21\u578b\u2026" spellcheck="false" autocomplete="off"></div>'
      : '';
    html += '<div class="wkbl-model-box">' +
      searchHtml +
      '<div class="wkbl-model-tools"><span class="wkbl-model-count" data-models="' + id + '">' + esc(countText) + '</span>' +
      '<span class="wkbl-model-tool-btns">' +
        '<button class="wkbl-link-btn" type="button" data-act="models-all" data-provider="' + id + '">\u5168\u9009</button>' +
        '<button class="wkbl-link-btn" type="button" data-act="models-none" data-provider="' + id + '">\u5168\u4e0d\u9009</button>' +
      '</span></div>' +
      '<div class="wkbl-model-list" data-models="' + id + '">' + rows + '</div>' +
      '<div class="wkbl-model-save-row"><button class="wkbl-btn primary wkbl-model-save" type="button" data-act="models-save" data-provider="' + id + '">\u4fdd\u5b58</button></div>' +
      '</div>';
    return html;
  }

  function opencodeQuotaHtml(id, ui, accounts, curCredits) {
    const busy = creditsLoading[id];
    const refreshBtn = '<button class="wkbl-icon-btn wkbl-credits-refresh" type="button" data-act="refresh-credits" data-provider="' + id + '" title="' + (busy ? '\u8bfb\u53d6\u4e2d' : '\u5237\u65b0') + '" aria-label="\u5237\u65b0"' + (busy ? ' disabled' : '') + '>' + ic('refresh', 13) + '</button>';
    const quota = curCredits && curCredits.quota ? curCredits.quota : null;
    let inner = '';
    if (accounts.length === 0) {
      inner = '<span class="wkbl-quota-hint">未登录</span>';
    } else if (curCredits && curCredits.authExpired) {
      inner = '<span class="wkbl-quota-hint bad">API Key 已过期</span>';
    } else if (curCredits && curCredits.error) {
      inner = '<span class="wkbl-quota-hint bad" title="' + esc(curCredits.error) + '">校验失败</span>';
    } else if (quota && quota.kind === 'meters' && Array.isArray(quota.meters) && quota.meters.length) {
      const meters = quota.meters.map((m) => {
        const pct = Math.max(0, Math.min(100, Number(m.percent) || 0));
        const bad = m.status === 'rate-limited' || pct >= 100;
        const resetMs = m.resetsAt ? Date.parse(m.resetsAt) : 0;
        const title = (m.label || m.id) + '：已用 ' + pct + '%' + (resetMs ? '，' + fmtDate(resetMs) + ' 重置' : '');
        return '<div class="wkbl-meter' + (bad ? ' bad' : '') + '" title="' + esc(title) + '">' +
          '<span class="wkbl-meter-label">' + esc(m.label || m.id) + '</span>' +
          '<span class="wkbl-meter-bar"><span class="wkbl-meter-fill" style="width:' + pct + '%"></span></span>' +
          '<span class="wkbl-meter-val">' + (bad ? '已用尽' : pct + '%') + '</span>' +
          '</div>';
      }).join('');
      inner = '<div class="wkbl-meters">' + meters + '</div>';
    } else if (creditsError[id]) {
      inner = '<span class="wkbl-quota-hint bad" title="' + esc(creditsError[id]) + '">读取失败</span>';
    } else {
      inner = '<span class="wkbl-quota-hint">' + (busy ? '读取中…' : '—') + '</span>';
    }
    return '<div class="wkbl-credits wkbl-credits-quota"><span class="wkbl-credits-label">额度</span>' + inner + refreshBtn + '</div>';
  }

  function providerHtml(id) {
    const p = (status.providers || {})[id];
    if (!p) return '<div class="wkbl-offline">\u672a\u627e\u5230\u94fe\u8def ' + esc(id) + '</div>';
    const ui = providerUi(id);
    const kind = kindOf(id);
    const accounts = p.accounts || [];
    const viewed = viewedAccount(id, accounts);
    const isBusy = busy.has(id);
    const dis = isBusy ? ' disabled' : '';
    const single = ui.singleAccount === true;

    let html = '<div class="wkbl-acct"><div class="wkbl-acct-top"><span class="wkbl-label">' + (single ? '\u8d26\u53f7' : '\u5f53\u524d\u8d26\u53f7') + '</span>';
    if (accounts.length === 0) {
      html += '<span class="wkbl-acct-empty">' + (kind === 'workbuddy' ? '\u672a\u767b\u5f55' : kind === 'trae' ? '\u672a\u68c0\u6d4b\u5230' : '\u672a\u767b\u5f55') + '</span>';
    } else if (single) {
      const a = accounts[0];
      const st = accountBadge(id, a);
      const tip = st.text + (a.keyError ? '\n' + a.keyError : '');
      html += '<span class="wkbl-acct-name wkbl-acct-static">' + esc(a.name || a.id) + '</span>' + accountSignalHtml(st, tip);
    } else {
      const name = viewed ? (viewed.name || viewed.id) : '\u672a\u9009\u62e9';
      html += '<span class="wkbl-switch"><button class="wkbl-acct-btn" type="button" data-act="acct-toggle" data-provider="' + id + '" aria-haspopup="true" aria-expanded="' + (openMenu === id) + '" title="\u4ec5\u67e5\u770b\u8d26\u53f7\u72b6\u6001\uff0c\u4e0d\u5207\u6362\u5b9e\u9645\u4f7f\u7528\u8d26\u53f7">' +
        '<span class="wkbl-acct-name">' + esc(name) + '</span><span class="wkbl-chev">' + ic('chevron-down', 12) + '</span></button>';
      if (openMenu === id) {
        html += '<div class="wkbl-menu" role="menu">' + accounts.map((a) => {
          const st = accountBadge(id, a);
          const cr = creditOf(id, a.id);
          const isViewed = viewed && viewed.id === a.id;
          let creditHtml = '';
          if (cr && cr.authExpired) {
            creditHtml = '<span class="wkbl-menu-credit err" title="' + esc(authExpiredHint(kind, cr.error)) + '">' + (cr.last ? '\u4e0a\u6b21 ' + fmtCredits(cr.last.total) : '\u767b\u5f55\u5931\u6548') + '</span>';
          } else if (cr && cr.error) {
            creditHtml = '<span class="wkbl-menu-credit err" title="' + esc(cr.error) + '">\u2014</span>';
          } else if (cr) {
            creditHtml = '<span class="wkbl-menu-credit" title="\u5269\u4f59\u79ef\u5206">' + fmtCredits(cr.total) + '</span>';
          }
          const tip = st.text === '\u767b\u5f55\u5931\u6548' ? authExpiredHint(kind, cr && cr.error) : st.text;
          return '<button class="wkbl-menu-item' + (isViewed ? ' viewed' : '') + '" type="button" role="menuitem" data-act="acct-view" data-provider="' + id + '" data-id="' + esc(a.id) + '">' +
            accountSignalHtml(st, tip) +
            '<span class="wkbl-menu-name">' + esc(a.name || a.id) + '</span>' +
            creditHtml +
            '</button>';
        }).join('') + '</div>';
      }
      html += '</span>';
      if (viewed && openMenu !== id) {
        const st = accountBadge(id, viewed);
        const tip = st.text === '\u767b\u5f55\u5931\u6548' ? authExpiredHint(kind, creditOf(id, viewed.id) && creditOf(id, viewed.id).error) : st.text;
        html += accountSignalHtml(st, tip);
      }
    }
    html += '</div>';

    if (kind === 'opencode') {
      html += opencodeQuotaHtml(id, ui, accounts, creditOf(id, 'default'));
    } else if (accounts.length > 0) {
      const curCredits = viewed ? creditOf(id, viewed.id) : null;
      html += '<div class="wkbl-credits">' +
        '<span class="wkbl-credits-label">\u5269\u4f59\u79ef\u5206</span>';
      if (curCredits && !curCredits.error) {
        html += '<span class="wkbl-credits-val">' + fmtCredits(curCredits.total) + '</span>';
      } else if (curCredits && curCredits.error) {
        if (curCredits.authExpired) {
          if (curCredits.last) {
            html += '<span class="wkbl-credits-val last" title="\u4e0a\u6b21\u6210\u529f\u8bfb\u6570 ' + esc(fmtDate(curCredits.last.at)) + '">' + fmtCredits(curCredits.last.total) + '</span>' +
              '<span class="wkbl-credits-sub">\u4e0a\u6b21\u8bfb\u6570</span>' +
              '<span class="wkbl-credits-err" title="' + esc(authExpiredHint(kind, curCredits.error)) + '">\u767b\u5f55\u5931\u6548</span>';
          } else {
            html += '<span class="wkbl-credits-val">\u2014</span><span class="wkbl-credits-err" title="' + esc(authExpiredHint(kind, curCredits.error)) + '">\u767b\u5f55\u5931\u6548</span>';
          }
        } else {
          html += '<span class="wkbl-credits-val">\u2014</span><span class="wkbl-credits-err" title="' + esc(curCredits.error) + '">\u8bfb\u53d6\u5931\u8d25</span>';
        }
      } else if (creditsError[id]) {
        html += '<span class="wkbl-credits-val">\u2014</span><span class="wkbl-credits-err" title="' + esc(creditsError[id]) + '">\u8bfb\u53d6\u5931\u8d25</span>';
      } else {
        html += '<span class="wkbl-credits-val">\u2014</span><span class="wkbl-credits-sub">' + (creditsLoading[id] ? '\u8bfb\u53d6\u4e2d\u2026' : '\u672a\u8bfb\u53d6') + '</span>';
      }
      html += '<button class="wkbl-icon-btn wkbl-credits-refresh" type="button" data-act="refresh-credits" data-provider="' + id + '" title="' + (creditsLoading[id] ? '\u8bfb\u53d6\u4e2d' : '\u5237\u65b0') + '" aria-label="\u5237\u65b0"' + (creditsLoading[id] ? ' disabled' : '') + '>' + ic('refresh', 13) + '</button>';
      html += '</div>';

    }


    const actOpen = actionsOpen === id;
    const actions = Array.isArray(ui.actions) && ui.actions.length
      ? ui.actions
      : (kind === 'workbuddy' ? ['login', 'refresh-token', 'refresh-catalog', 'sync-models'] : ['login', 'login-private', 'rescan', 'refresh-token', 'refresh-catalog', 'sync-models']);
    const actionBtn = (name) => {
      if (name === 'login') return '<button class="wkbl-btn primary" type="button" data-act="login" data-provider="' + id + '"' + dis + '>' + (kind === 'workbuddy' ? '\u767b\u5f55' : '\u6d4f\u89c8\u5668\u767b\u5f55') + '</button>';
      if (name === 'login-private') return '<button class="wkbl-btn" type="button" data-act="login-private" data-provider="' + id + '" title="\u5728\u65e0\u75d5\u7a97\u53e3\u6253\u5f00\u6388\u6743\u9875\uff0c\u7528\u4e8e\u767b\u5f55\u53e6\u4e00\u4e2a Trae \u8d26\u53f7"' + dis + '>\u65e0\u75d5\u767b\u5f55</button>';
      if (name === 'rescan') return '<button class="wkbl-btn" type="button" data-act="rescan" data-provider="' + id + '"' + dis + '>\u68c0\u6d4b\u767b\u5f55</button>';
      if (name === 'update-key') return '<button class="wkbl-btn' + (keyOpen === id ? ' primary' : '') + '" type="button" data-act="key-toggle" data-provider="' + id + '"' + dis + '>\u66f4\u65b0\u5bc6\u94a5</button>';
      if (name === 'refresh-token') return '<button class="wkbl-btn" type="button" data-act="refresh-token" data-provider="' + id + '"' + dis + '>\u5237\u65b0\u4ee4\u724c</button>';
      if (name === 'refresh-catalog') return '<button class="wkbl-btn" type="button" data-act="refresh-catalog" data-provider="' + id + '"' + dis + '>\u5237\u65b0\u6a21\u578b</button>';
      if (name === 'sync-models') return '<button class="wkbl-btn" type="button" data-act="sync-models" data-provider="' + id + '"' + dis + '>\u540c\u6b65\u5230\u914d\u7f6e</button>';
      return '';
    };
    const keyBox = keyOpen === id
      ? '<div class="wkbl-key-box"><div class="wkbl-key-hint">\u5230 OpenCode Console \u7684 API keys \u9875\u9762\u65b0\u5efa Key \u540e\u7c98\u8d34\u5230\u8fd9\u91cc\u4fdd\u5b58\uff1b\u4f1a\u5199\u56de opencode \u7684 auth.json\uff08\u539f\u6587\u4ef6\u81ea\u52a8\u5907\u4efd\uff09\uff0c\u65e0\u9700\u91cd\u542f\u3002</div>' +
        '<div class="wkbl-login-paste-row"><input class="wkbl-key-input" type="password" data-provider="' + id + '" value="' + esc(keyDrafts[id] || '') + '" placeholder="\u7c98\u8d34 API Key" spellcheck="false" autocomplete="off">' +
        '<button class="wkbl-btn primary wkbl-btn-sm" type="button" data-act="key-save" data-provider="' + id + '"' + dis + '>\u4fdd\u5b58</button>' +
        '<button class="wkbl-btn wkbl-btn-sm" type="button" data-act="key-cancel" data-provider="' + id + '">\u53d6\u6d88</button></div></div>'
      : '';
    const actionsSpanLast = actions.length % 2 === 0 && actions[0] === 'login';
    html += '<div class="wkbl-actions' + (actOpen ? ' open' : '') + '">' +
      '<button class="wkbl-actions-toggle" type="button" data-act="actions-toggle" data-provider="' + id + '" aria-expanded="' + actOpen + '">' +
        '<span>\u8d26\u53f7\u4e0e\u6a21\u578b\u64cd\u4f5c</span><span class="wkbl-actions-arrow">' + ic(actOpen ? 'chevron-down' : 'chevron-right', 12) + '</span>' +
      '</button>' +
      (actOpen ? '<div class="wkbl-actions-body"><div class="wkbl-actions-grid' + (actionsSpanLast ? ' is-span-last' : '') + '">' + actions.map(actionBtn).join('') + '</div>' + keyBox + '</div>' : '') +
      '</div>';
    html += '</div>';

    if (accounts.length === 0) {
      html += '<div class="wkbl-meta">' + (kind === 'workbuddy'
        ? '\u8fd8\u6ca1\u6709\u8d26\u53f7\uff0c\u70b9\u51fb\u300c\u767b\u5f55\u300d\u6dfb\u52a0\u3002'
        : kind === 'trae'
          ? '\u70b9\u51fb\u300c\u6d4f\u89c8\u5668\u767b\u5f55\u300d\u5728\u6d4f\u89c8\u5668\u4e2d\u767b\u5f55\u6dfb\u52a0 Trae \u8d26\u53f7\uff1b\u6216\u5728 Trae IDE \u767b\u5f55\u540e\u70b9\u300c\u68c0\u6d4b\u767b\u5f55\u300d\u3002'
          : '\u8fd8\u6ca1\u6709\u68c0\u6d4b\u5230 API Key\uff1a\u5728 opencode \u4e2d\u767b\u5f55\u540e\u70b9\u300c\u68c0\u6d4b\u767b\u5f55\u300d\uff0c\u6216\u70b9\u300c\u66f4\u65b0\u5bc6\u94a5\u300d\u586b\u5165\u3002') + '</div>';
    }

    if (loginState[id]) {
      const ls = loginState[id];
      const traeBox = kind === 'trae';
      html += '<div class="wkbl-login">' +
        '<div class="wkbl-login-text">' + (traeBox
          ? '\u5728' + (ls.private ? '\u65e0\u75d5\u7a97\u53e3' : '\u6d4f\u89c8\u5668') + '\u5b8c\u6210 Trae \u6388\u6743\u540e\u4f1a\u6dfb\u52a0\u5e76\u5207\u6362\u8d26\u53f7\uff08\u672a\u6253\u5f00\u53ef\u590d\u5236\u4e0b\u65b9\u94fe\u63a5\uff09\u3002'
          : '\u5728\u6d4f\u89c8\u5668\u4e2d\u6253\u5f00\u4e0b\u9762\u7684\u94fe\u63a5\u5b8c\u6210\u767b\u5f55\uff0c\u5b8c\u6210\u540e\u8fd9\u91cc\u4f1a\u81ea\u52a8\u66f4\u65b0\uff1a') + '</div>' +
        '<a class="wkbl-login-url" href="' + esc(ls.url) + '" target="_blank" rel="noopener">' + esc(ls.url) + '</a>' +
        (traeBox
          ? '<div class="wkbl-login-paste-row"><input class="wkbl-login-paste" type="text" value="' + esc(ls.paste || '') + '" placeholder="\u82e5\u672a\u81ea\u52a8\u5b8c\u6210\uff0c\u7c98\u8d34\u767b\u5f55\u540e\u6d4f\u89c8\u5668\u5730\u5740\u680f\u7684\u5b8c\u6574\u94fe\u63a5" spellcheck="false">' +
            '<button class="wkbl-btn wkbl-btn-sm" type="button" data-act="submit-callback" data-provider="' + id + '">\u5b8c\u6210\u767b\u5f55</button></div>'
          : '') +
        '<div class="wkbl-btns">' +
          '<button class="wkbl-btn wkbl-btn-sm" type="button" data-act="copy-login" data-provider="' + id + '">\u590d\u5236\u94fe\u63a5</button>' +
          '<button class="wkbl-btn wkbl-btn-sm" type="button" data-act="cancel-login" data-provider="' + id + '">\u53d6\u6d88</button>' +
        '</div>' +
        '</div>';
    }

    html += modelsHtml(id, kind, (p.catalog && p.catalog.models) || 0);
    return html;
  }

  function positionAcctMenu() {
    const host = document.getElementById('wkbl-panel-host');
    if (!host || !openMenu) return;
    const menu = host.querySelector('.wkbl-menu');
    const btn = host.querySelector('.wkbl-acct-btn[data-provider="' + openMenu + '"]');
    if (!menu || !btn) return;
    const hr = host.getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    const width = Math.max(210, Math.min(300, hr.width - 8));
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, hr.left + 4));
    const top = Math.max(8, Math.min(window.innerHeight - 140, br.bottom + 6));
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
    menu.style.width = width + 'px';
    menu.style.maxHeight = Math.max(140, Math.min(240, window.innerHeight - top - 12)) + 'px';
  }

  function ctxMenuHtml() {
    if (!ctxOpen) return '';
    const provider = ctxOpen.provider;
    const md = modelsData[provider];
    if (!md || !Array.isArray(md.models)) return '';
    const m = md.models.find((x) => x.id === ctxOpen.modelId);
    if (!m) return '';
    const ctx = ctxOptionsFor(m, md);
    return '<div class="wkbl-ctx-menu" role="listbox">' + ctx.options.map((o) =>
      '<button class="wkbl-ctx-item' + (o.value === ctx.sel ? ' active' : '') + '" type="button" role="option" aria-selected="' + (o.value === ctx.sel) + '" data-act="ctx-pick" data-provider="' + esc(provider) + '" data-id="' + esc(m.id) + '" data-value="' + o.value + '">' + esc(o.label) + '</button>').join('') + '</div>';
  }

  function positionCtxMenu() {
    const host = document.getElementById('wkbl-panel-host');
    if (!host || !ctxOpen) return;
    const menu = host.querySelector('.wkbl-ctx-menu');
    if (!menu) return;
    let btn = null;
    for (const b of host.querySelectorAll('.wkbl-ctx-btn')) {
      if ((b.getAttribute('data-provider') || '') === ctxOpen.provider && (b.getAttribute('data-id') || '') === ctxOpen.modelId) { btn = b; break; }
    }
    if (!btn) return;
    const br = btn.getBoundingClientRect();
    const width = Math.max(54, Math.round(br.width));
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, Math.round(br.right) - width));
    const mh = menu.offsetHeight || 0;
    let top = br.bottom + 4;
    if (top + mh > window.innerHeight - 8) top = Math.max(8, br.top - mh - 4);
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
    menu.style.width = width + 'px';
  }

  const IMAGE_CHANNELS = ['workbuddy-global', 'workbuddy-cn'];
  const IMAGE_GROUPS = [
    { key: 'generate', tag: 'text-to-image', title: '\u6587\u751f\u56fe' },
    { key: 'edit', tag: 'image-to-image', title: '\u6539\u56fe' },
  ];

  function imageModelRowHtml(group, m, selected) {
    const isSelected = selected === m.id;
    const displayName = String(m.name || m.id).replace(/\s*[（(]无水印[）)]\s*/g, '');
    const noWatermark = /无水印/.test(String(m.name || '')) || m.id === 'hunyuan-image-v3.0';
    const badge = noWatermark ? '<span class="wkbl-image-badge">\u65e0\u6c34\u5370</span>' : '';
    return '<button class="wkbl-image-row' + (isSelected ? ' on' : '') + '" type="button" data-act="image-pick" data-kind="' + esc(group.key) + '" data-model="' + esc(m.id) + '" aria-pressed="' + (isSelected ? 'true' : 'false') + '" title="' + esc(displayName + ' \u00b7 ' + m.id) + '"' + (imageSaving === group.key ? ' disabled' : '') + '>' +
      '<span class="wkbl-image-name">' + esc(displayName) + '</span>' + badge + '</button>';
  }

  function imagePanelHtml() {
    const onlyNote = '<div class="wkbl-image-only">\u53ea\u652f\u6301 WorkBuddy \u6e20\u9053</div>';
    let html = '<div class="wkbl-image">' +
      '<div class="wkbl-image-head"><span class="wkbl-label">\u751f\u56fe\u6a21\u578b</span>' +
      '<button class="wkbl-icon-btn" type="button" data-act="image-refresh" title="\u5237\u65b0\u751f\u56fe\u6a21\u578b" aria-label="\u5237\u65b0\u751f\u56fe\u6a21\u578b"' + (imageLoading ? ' disabled' : '') + '>' + ic('refresh', 13) + '</button></div>';
    if (imageLoading && !imageData) return html + '<div class="wkbl-meta">\u52a0\u8f7d\u4e2d\u2026</div>' + onlyNote + '</div>';
    if (imageError && !imageData) {
      return html + '<div class="wkbl-meta bad">' + esc(imageError) + '</div><div class="wkbl-btns"><button class="wkbl-btn wkbl-btn-sm" type="button" data-act="image-refresh">\u91cd\u8bd5</button></div>' + onlyNote + '</div>';
    }
    if (!imageData) return html + onlyNote + '</div>';
    const defaults = imageData.defaults || {};
    const providersData = imageData.providers || {};
    let anyModels = false;
    for (const group of IMAGE_GROUPS) {
      const selected = defaults[group.key] || '';
      const availableIds = [];
      const blocks = [];
      for (const pid of IMAGE_CHANNELS) {
        const entry = providersData[pid];
        if (!entry) continue;
        const label = FULL[pid] || pid;
        if (!entry.ok) {
          const reason = String(entry.error || '\u4e0d\u53ef\u7528');
          const short = /\u5c1a\u672a\u767b\u5f55/.test(reason) ? '\u672a\u767b\u5f55' : reason;
          blocks.push('<div class="wkbl-image-channel"><span class="wkbl-image-ch-name">' + esc(label) + '</span><span class="wkbl-image-ch-state bad" title="' + esc(reason) + '">' + esc(short) + '</span></div>');
          continue;
        }
        const models = (Array.isArray(entry.models) ? entry.models : []).filter((m) => Array.isArray(m.tags) && m.tags.includes(group.tag));
        if (!models.length) continue;
        anyModels = true;
        for (const m of models) availableIds.push(m.id);
        blocks.push('<div class="wkbl-image-channel"><span class="wkbl-image-ch-name">' + esc(label) + '</span></div>' +
          models.map((m) => imageModelRowHtml(group, m, selected)).join(''));
      }
      html += '<div class="wkbl-image-group"><div class="wkbl-image-group-title">' + esc(group.title) + '</div>';
      if (selected && !availableIds.includes(selected)) {
        html += '<div class="wkbl-image-warn">\u5f53\u524d\u9ed8\u8ba4 ' + esc(selected) + ' \u4e0d\u53ef\u7528\uff0c\u5c06\u56de\u9000\u6e20\u9053\u9ed8\u8ba4\u6a21\u578b</div>';
      }
      html += blocks.length ? blocks.join('') : '<div class="wkbl-meta">\u6682\u65e0\u53ef\u7528\u6a21\u578b</div>';
      html += '</div>';
    }
    if (imageError) html += '<div class="wkbl-meta bad">\u5237\u65b0\u5931\u8d25\uff1a' + esc(imageError) + '</div>';
    if (!anyModels) html += '<div class="wkbl-meta">\u8bf7\u5148\u5728 WorkBuddy \u9875\u767b\u5f55\u8d26\u53f7\u3002</div>';
    return html + onlyNote + '</div>';
  }

  async function loadImageModels(force) {
    if (imageLoading) return;
    if (imageData && !force) return;
    imageLoading = true;
    imageError = '';
    if (canAutoRender()) render();
    try {
      imageData = await api('/api/images/models');
    } catch (e) {
      imageError = String((e && e.message) || e);
    } finally {
      imageLoading = false;
      if (canAutoRender()) render();
    }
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
        html += platformTabsHtml();
        if (activePlatform === IMAGE_TAB) html += imagePanelHtml();
        else html += channelTabsHtml() + providerHtml(activeTab);
      }
    }
    html += ctxMenuHtml();
    host.innerHTML = html;
    positionAcctMenu();
    positionCtxMenu();
    syncPanelNotices();
    if (!collapsed && online && status && activePlatform === IMAGE_TAB && !imageError) loadImageModels(false).catch(() => {});
  }

  function repaintModelList(provider) {
    const md = modelsData[provider];
    const box = document.querySelector('.wkbl-model-list[data-models="' + provider + '"]');
    if (!md || !box) return;
    const kind = kindOf(provider);
    const p0 = status && status.providers ? status.providers[provider] : null;
    const curAcct0 = viewedAccount(provider, (p0 && p0.accounts) || []);
    const curId = curAcct0 ? curAcct0.id : '';
    const disabledSet = new Set(md.disabled || []);
    const visible = filteredModels(provider, md);
    box.innerHTML = visible.map((m) => modelRowHtml(provider, kind, m, md, disabledSet, curId)).join('');
    const count = document.querySelector('.wkbl-model-count[data-models="' + provider + '"]');
    if (count) {
      const enabled = md.models.filter((m) => !disabledSet.has(m.id)).length;
      const query = String(modelsQuery[provider] || '').trim();
      count.textContent = '\u5df2\u542f\u7528 ' + enabled + ' / ' + md.models.length + (query ? ' \u00b7 \u663e\u793a ' + visible.length : '');
    }
  }

  function updateModelCount(provider) {
    const md = modelsData[provider];
    if (!md) return;
    const disabledSet = new Set(md.disabled || []);
    const enabled = md.models.filter((m) => !disabledSet.has(m.id)).length;
    const count = document.querySelector('.wkbl-model-count[data-models="' + provider + '"]');
    if (count) {
      const visible = filteredModels(provider, md).length;
      const query = String(modelsQuery[provider] || '').trim();
      count.textContent = '\u5df2\u542f\u7528 ' + enabled + ' / ' + md.models.length + (query ? ' \u00b7 \u663e\u793a ' + visible : '');
    }
    const head = document.querySelector('.wkbl-models-toggle[data-provider="' + provider + '"]');
    if (head) {
      const ui = providerUi(provider);
      const prefix = ic(modelsOpen[provider] ? 'chevron-down' : 'chevron-right', 12);
      head.innerHTML = '<span class="wkbl-chev">' + prefix + '</span><span>' + esc(ui.modelTitle || '\u6a21\u578b\u4e0e\u500d\u7387') + '\uff08\u5df2\u542f\u7528 ' + enabled + ' / ' + md.models.length + '\uff09</span>';
    }
  }

  async function loadModels(provider) {
    if (modelsLoading[provider]) return;
    modelsLoading[provider] = true;
    modelsError[provider] = '';
    render();
    try {
      const r = await api('/api/models?provider=' + encodeURIComponent(provider));
      const list = Array.isArray(r.models) ? r.models : [];
      const ext = Array.isArray(r.extended) ? r.extended : list.filter((m) => m && m.extendedContext === true).map((m) => m.id);
      modelsData[provider] = {
        models: list,
        disabled: Array.isArray(r.disabled) ? r.disabled : [],
        extended: new Set(ext),
        budgets: r.budgets && typeof r.budgets === 'object' && !Array.isArray(r.budgets) ? { ...r.budgets } : {},
      };
      dirtyProviders.delete(provider);
    } catch (e) {
      modelsError[provider] = String((e && e.message) || e);
    } finally {
      modelsLoading[provider] = false;
      syncExhaustedLabels();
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
        if (hint) notifyOnce('login-hint:' + provider + ':' + hint, hint, true, 60000);
      }
      return;
    }
    clearInterval(ls.timer);
    if (r.error) {
      ls.error = String(r.error);
      setToast(ls.error, true);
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
      await Promise.all(allChannels().map((id) => refreshCredits(id, true)));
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
      if (openMenu !== null || platformOpen || ctxOpen !== null) {
        openMenu = null;
        platformOpen = false;
        ctxOpen = null;
        render();
      }
      return;
    }
    const act = btn.getAttribute('data-act');
    const provider = btn.getAttribute('data-provider') || activeTab;
    if (act !== 'platform-toggle' && act !== 'platform-pick') platformOpen = false;
    if (act !== 'acct-toggle' && act !== 'acct-view' && openMenu !== null) openMenu = null;
    if (act !== 'ctx-toggle' && act !== 'ctx-pick' && ctxOpen !== null) ctxOpen = null;

    if (act === 'dock-close') {
      setCollapsed(true);
      return;
    }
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
    if (act === 'platform-toggle') {
      platformOpen = !platformOpen;
      openMenu = null;
      render();
      return;
    }
    if (act === 'platform-pick') {
      const pid = btn.getAttribute('data-platform') || '';
      const pf = platforms.find((p) => p.id === pid);
      platformOpen = false;
      if (!pf) { render(); return; }
      activePlatform = pf.id;
      if (pf.id === IMAGE_TAB) {
        activeTab = IMAGE_TAB;
        writePref('wkbl.tab', activeTab);
      } else if (!pf.channels.includes(activeTab)) {
        activeTab = pf.channels[0];
        writePref('wkbl.tab', activeTab);
      }
      openMenu = null;
      actionsOpen = '';
      keyOpen = '';
      render();
      if (pf.id === IMAGE_TAB) loadImageModels(false).catch(() => {});
      else refreshCredits(activeTab).catch(() => {});
      return;
    }
    if (act === 'image-refresh') {
      await loadImageModels(true);
      return;
    }
    if (act === 'image-pick') {
      const kind = btn.getAttribute('data-kind') || '';
      const model = btn.getAttribute('data-model') || '';
      if (!kind || !model || imageSaving) return;
      imageSaving = kind;
      try {
        const r = await api('/api/images/defaults', { method: 'POST', body: JSON.stringify({ [kind]: model }) });
        if (r && r.defaults) imageData = { ...(imageData || {}), defaults: r.defaults };
        setToast((kind === 'edit' ? '已设为默认改图模型：' : '已设为默认生图模型：') + model);
      } catch (e) {
        setToast('保存失败：' + String((e && e.message) || e), true);
      } finally {
        imageSaving = '';
        if (canAutoRender()) render();
      }
      return;
    }
    if (act === 'tab') {
      activeTab = provider;
      const pfTab = platforms.find((p) => p.channels.includes(provider));
      if (pfTab) activePlatform = pfTab.id;
      writePref('wkbl.tab', provider);
      openMenu = null;
      actionsOpen = '';
      keyOpen = '';
      render();
      refreshCredits(provider).catch(() => {});
      return;
    }
    if (act === 'acct-toggle') {
      openMenu = openMenu === provider ? null : provider;
      render();
      return;
    }
    if (act === 'acct-view') {
      const accountId = btn.getAttribute('data-id') || '';
      openMenu = null;
      setViewedAccount(provider, accountId);
      render();
      return;
    }
    if (act === 'actions-toggle') {
      actionsOpen = actionsOpen === provider ? '' : provider;
      openMenu = null;
      render();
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
        const path = provider === 'trae-cn' ? '/api/trae-cn/discover' : '/api/' + provider + '/catalog/refresh';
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
      await runAction(provider, async () => {
        const r = await api('/api/' + provider + '/rescan', { method: 'POST', body: '{}' });
        await refreshStatus({ skipRender: true });
        await refreshCredits(provider, true);
        if (provider === 'trae-cn') {
          setToast('已重新检测：' + (typeof r.accounts === 'number' ? r.accounts : 0) + ' 个账号');
        } else if (kindOf(provider) === 'opencode') {
          const ok = r.keyState === 'ok';
          setToast(ok ? '登录有效' : (r.keyState === 'expired' ? 'API Key 已过期，请更新密钥' : '未检测到有效登录'), !ok);
        } else {
          setToast('已重新检测');
        }
      });
      return;
    }
    if (act === 'key-toggle') {
      keyOpen = keyOpen === provider ? '' : provider;
      if (keyOpen) actionsOpen = provider;
      openMenu = null;
      render();
      return;
    }
    if (act === 'key-cancel') {
      keyOpen = '';
      delete keyDrafts[provider];
      render();
      return;
    }
    if (act === 'key-save') {
      const host = document.getElementById('wkbl-panel-host');
      const input = host ? host.querySelector('.wkbl-key-input[data-provider="' + provider + '"]') : null;
      const key = String((input && input.value) || keyDrafts[provider] || '').trim();
      if (!key) {
        setToast('请先粘贴 API Key', true);
        return;
      }
      await runAction(provider, async () => {
        const r = await api('/api/' + provider + '/set-key', { method: 'POST', body: JSON.stringify({ key }) });
        if (!r || !r.ok) throw new Error((r && r.error) || '保存失败');
        keyOpen = '';
        delete keyDrafts[provider];
        delete modelsData[provider];
        await refreshStatus({ skipRender: true });
        await refreshCredits(provider, true);
        setToast('API Key 已保存并校验通过');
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
    if (act === 'model-toggle') {
      const md = modelsData[provider];
      const modelId = btn.getAttribute('data-id') || '';
      if (!md || !modelId) return;
      const next = new Set(md.disabled || []);
      const turningOn = next.has(modelId);
      if (turningOn) next.delete(modelId); else next.add(modelId);
      md.disabled = Array.from(next);
      const row = btn.closest('.wkbl-model-row');
      if (row) {
        row.classList.toggle('on', turningOn);
        row.classList.toggle('off', !turningOn);
        row.setAttribute('aria-pressed', turningOn ? 'true' : 'false');
      }
      dirtyProviders.add(provider);
      updateModelCount(provider);
      return;
    }
    if (act === 'model-ext-toggle') {
      const md = modelsData[provider];
      const modelId = btn.getAttribute('data-id') || '';
      if (!md || !modelId) return;
      if (!(md.extended instanceof Set)) md.extended = new Set();
      const turningOn = !md.extended.has(modelId);
      if (turningOn) md.extended.add(modelId); else md.extended.delete(modelId);
      btn.classList.toggle('on', turningOn);
      btn.setAttribute('aria-pressed', turningOn ? 'true' : 'false');
      dirtyProviders.add(provider);
      return;
    }
    if (act === 'ctx-toggle') {
      const modelId = btn.getAttribute('data-id') || '';
      const same = ctxOpen && ctxOpen.provider === provider && ctxOpen.modelId === modelId;
      ctxOpen = same ? null : { provider, modelId };
      platformOpen = false;
      openMenu = null;
      render();
      return;
    }
    if (act === 'ctx-pick') {
      const modelId = btn.getAttribute('data-id') || '';
      const md = modelsData[provider];
      const value = Math.round(Number(btn.getAttribute('data-value')) || 0);
      const model = md && Array.isArray(md.models) ? md.models.find((x) => x.id === modelId) : null;
      const nativeCtx = Math.round(Number(model && model.contextWindow) || 0);
      ctxOpen = null;
      if (md && modelId) {
        if (!md.budgets || typeof md.budgets !== 'object') md.budgets = {};
        if (value > 0 && value < nativeCtx) md.budgets[modelId] = value; else delete md.budgets[modelId];
        dirtyProviders.add(provider);
      }
      repaintModelList(provider);
      render();
      return;
    }
    if (act === 'model-ctx') {
      return;
    }
    if (act === 'models-all' || act === 'models-none') {
      const box = document.querySelector('.wkbl-model-list[data-models="' + provider + '"]');
      const md = modelsData[provider];
      if (!box) return;
      const all = act === 'models-all';
      box.querySelectorAll('.wkbl-model-row').forEach((row) => {
        row.classList.toggle('on', all);
        row.classList.toggle('off', !all);
        row.setAttribute('aria-pressed', all ? 'true' : 'false');
      });
      if (md) md.disabled = all ? [] : md.models.map((m) => m.id);
      dirtyProviders.add(provider);
      updateModelCount(provider);
      return;
    }
    if (act === 'models-save') {
      const md = modelsData[provider];
      if (!md) return;
      const disabled = Array.from(new Set(md.disabled || []));
      const extended = md.extended instanceof Set ? Array.from(md.extended) : [];
      const budgets = md.budgets && typeof md.budgets === 'object' ? md.budgets : {};
      await runAction(provider, async () => {
        await api('/api/disabled-models', { method: 'POST', body: JSON.stringify({ provider, disabled }) });
        if (provider === 'trae-cn') {
          await api('/api/extended-context', { method: 'POST', body: JSON.stringify({ provider, models: extended }) });
        } else if (provider.startsWith('workbuddy')) {
          await api('/api/context-budget', { method: 'POST', body: JSON.stringify({ provider, budgets }) });
        }
        md.disabled = disabled;
        dirtyProviders.delete(provider);
        const budgetCount = provider.startsWith('workbuddy') ? Object.keys(budgets).length : 0;
        setToast('已保存：启用 ' + (md.models.length - disabled.length) + ' / ' + md.models.length + ' 个模型'
          + (provider === 'trae-cn' ? '，扩展上下文 ' + extended.length + ' 个' : '')
          + (budgetCount ? '，上下文挡位 ' + budgetCount + ' 个' : '')
          + '；重启或 /reload 后生效');
      });
      return;
    }
  }

  function bindHost(host) {
    if (!host || host.__wkblBound) return;
    host.__wkblBound = true;
    host.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick(e).catch((err) => setToast(String((err && err.message) || err), true));
    });
    host.addEventListener('scroll', () => {
      if (openMenu) positionAcctMenu();
      if (ctxOpen) {
        positionCtxMenu();
        let btn = null;
        for (const b of host.querySelectorAll('.wkbl-ctx-btn')) {
          if ((b.getAttribute('data-provider') || '') === ctxOpen.provider && (b.getAttribute('data-id') || '') === ctxOpen.modelId) { btn = b; break; }
        }
        if (btn) {
          const hr = host.getBoundingClientRect();
          const br = btn.getBoundingClientRect();
          if (br.bottom < hr.top || br.top > hr.bottom) { ctxOpen = null; render(); }
        }
      }
    });
    host.addEventListener('input', (e) => {
      const target = e.target;
      if (!target || !target.closest) return;
      const search = target.closest('.wkbl-model-search');
      if (search) {
        const provider = search.getAttribute('data-provider') || activeTab;
        modelsQuery[provider] = search.value;
        repaintModelList(provider);
        return;
      }
      const keyInput = target.closest('.wkbl-key-input');
      if (keyInput) {
        keyDrafts[keyInput.getAttribute('data-provider') || activeTab] = keyInput.value;
        return;
      }
      const input = target.closest('.wkbl-login-paste');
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
    loadingSid: '',
    cache: {},
    bindings: {},
    active: [],
    bindingsAt: 0,
    bindingsLoading: false,
  };
  let composerEnsureTimer = null;

  function composerSessionId() {
    let side = '';
    let route = '';
    try {
      const el = document.querySelector('.s-item.cur[data-session-id]');
      const sid = el && el.getAttribute('data-session-id');
      if (sid && /^[A-Za-z0-9._-]+$/.test(sid)) side = sid;
    } catch (e) { /* ignore */ }
    try {
      const m = String(location.pathname || '').match(/\/sessions\/([^/?#]+)/);
      if (m) {
        const sid = decodeURIComponent(m[1]);
        if (/^[A-Za-z0-9._-]+$/.test(sid)) route = sid;
      }
    } catch (e) { /* ignore */ }
    if (side && route && side !== route) {
      if (composer.sessionId && side !== composer.sessionId) return side;
      return route;
    }
    return route || side || '';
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
    const label = modelPillText();
    if (label && composer.labels.length) {
      const candidates = composer.labels.filter((x) => labelMatches(label, x.label));
      if (candidates.length) {
        const uniq = [...new Set(candidates.map((c) => c.providerId))];
        if (uniq.length === 1) return uniq[0];
        if (composer.lastProviderId && candidates.some((c) => c.providerId === composer.lastProviderId)) return composer.lastProviderId;
      }
    }
    const modelId = storeActiveModelId();
    if (modelId) {
      const prefix = modelId.split('/')[0];
      if (allChannels().includes(prefix)) return prefix;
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

  function accountsForSession(sid) {
    if (!sid) return null;
    const cached = composer.cache[sid];
    if (cached) return cached;
    const rec = composer.bindings && typeof composer.bindings === 'object' ? composer.bindings[sid] : null;
    if (rec && typeof rec === 'object') {
      return {
        accounts: rec.accounts && typeof rec.accounts === 'object' ? rec.accounts : {},
        lastProviderId: rec.lastProviderId || '',
        lastModel: rec.lastModel || '',
      };
    }
    return null;
  }

  function applyBindingsToCurrentSession() {
    const sid = composerSessionId();
    if (!sid || sid !== composer.sessionId) return;
    if (Date.now() - composer.fetchedAt <= 1500) return;
    const known = accountsForSession(sid);
    if (!known) return;
    const nextAccounts = known.accounts || {};
    const nextLast = known.lastProviderId || '';
    if (JSON.stringify(nextAccounts) === JSON.stringify(composer.accounts) && nextLast === composer.lastProviderId) return;
    composer.accounts = { ...nextAccounts };
    composer.lastProviderId = nextLast;
    syncExhaustedLabels();
    paintComposerChip();
    if (composer.open) renderComposerMenu();
  }

  async function refreshComposerBindings(force) {
    if (composer.bindingsLoading) return;
    if (!force && Date.now() - composer.bindingsAt < 2500) return;
    composer.bindingsLoading = true;
    try {
      const r = await api('/api/session-accounts');
      composer.bindings = r && r.sessions && typeof r.sessions === 'object' ? r.sessions : {};
      composer.active = r && Array.isArray(r.active) ? r.active : [];
      composer.bindingsAt = Date.now();
      applyBindingsToCurrentSession();
    } catch (e) { /* ignore */ } finally {
      composer.bindingsLoading = false;
    }
  }

  function providerFromModelId(modelId) {
    const prefix = String(modelId || '').split('/')[0];
    return prefix && allChannels().includes(prefix) ? prefix : '';
  }

  function defaultAccountIdOf(providerId) {
    const accounts = providerAccounts(providerId);
    const def = accounts.find((a) => a.selected === true);
    if (def) return def.id;
    return accounts.length === 1 ? accounts[0].id : '';
  }

  function effectiveAccountIdOf(providerId) {
    const accounts = providerAccounts(providerId);
    const bound = composer.accounts[providerId] || '';
    if (bound && accounts.some((a) => a.id === bound)) return bound;
    return defaultAccountIdOf(providerId);
  }

  function busyAccountSet() {
    const out = new Set();
    const add = (pid, aid) => { if (pid && aid) out.add(pid + '\0' + aid); };
    try {
      const pinia = kimiPinia();
      const stores = pinia && pinia._s ? pinia._s : null;
      const ss = stores ? stores.get('kimi.sessions') : null;
      const sessions = ss && Array.isArray(ss.sessions) ? ss.sessions : null;
      if (!sessions) {
        for (const row of composer.active || []) {
          if (row && row.provider && row.accountId) add(row.provider, row.accountId);
        }
        return out;
      }
      const agentStates = stores.get('kimi.agentStates');
      for (const sess of sessions) {
        if (!sess || !sess.id) continue;
        let busy;
        if (sess.busy !== undefined || sess.mainTurnActive !== undefined) {
          busy = sess.busy === true || sess.mainTurnActive === true;
        } else if (agentStates && typeof agentStates.running === 'function') {
          try { busy = agentStates.running(sess.id, 'main') === true; } catch (e) { busy = false; }
        } else {
          busy = false;
        }
        if (!busy) continue;
        const rec = composer.bindings[sess.id] || {};
        const bound = rec.accounts && typeof rec.accounts === 'object' ? rec.accounts : {};
        const pid = rec.lastProviderId || providerFromModelId(sess.model);
        if (!pid) continue;
        const aid = bound[pid] || rec.lastAccountId || defaultAccountIdOf(pid);
        if (aid) add(pid, aid);
      }
    } catch (e) { /* ignore */ }
    return out;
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
      title: (FULL[pid] || pid) + ' · 点击选择本会话账号',
    };
  }

  let pillFreePrefix = null;
  let pillFreeBusy = false;
  function pillFreeExhausted(fullLabel) {
    const hit = (composer.labels || []).find((x) => x.label === fullLabel || labelMatches(fullLabel, x.label));
    if (!hit) return false;
    const q = freeQuotaEntry(hit.providerId, effectiveAccountIdOf(hit.providerId), hit.modelId);
    return !!(q && q.exhausted);
  }
  function paintComposerPillFree() {
    if (pillFreeBusy) return;
    const el = document.querySelector('.composer .model-pill .mp-name');
    if (!el) { pillFreePrefix = null; return; }
    const span = el.querySelector('.wkbl-pill-free');
    const textNodes = [];
    for (const n of el.childNodes) {
      if (n.nodeType === 3) textNodes.push(n);
      else if (n.nodeType === 1 && n.classList && n.classList.contains('wkbl-pill-free')) continue;
      else return;
    }
    if (textNodes.length > 1) return;
    const node = textNodes[0] || null;
    const raw = node ? (node.nodeValue || '') : '';
    pillFreeBusy = true;
    try {
      if (/FREE$/.test(raw)) {
        const prefix = raw.slice(0, -4);
        if (node.nodeValue !== prefix) node.nodeValue = prefix;
        let s = span;
        if (!s) {
          s = document.createElement('span');
          s.className = 'wkbl-pill-free';
          el.appendChild(s);
        }
        const label = pillFreeExhausted(raw) ? 'GONE' : 'FREE';
        if (s.textContent !== label) s.textContent = label;
        pillFreePrefix = prefix;
      } else if (span && pillFreePrefix !== null && raw === pillFreePrefix) {
        const label = pillFreeExhausted(pillFreePrefix + 'FREE') ? 'GONE' : 'FREE';
        if (span.textContent !== label) span.textContent = label;
      } else {
        if (span) span.remove();
        pillFreePrefix = null;
      }
    } finally {
      pillFreeBusy = false;
    }
  }

  function paintComposerChip() {
    const chip = composer.chipEl && composer.chipEl.isConnected ? composer.chipEl : document.getElementById('wkbl-composer-acct');
    if (!chip) { paintComposerPillFree(); return; }
    composer.chipEl = chip;
    const st = chipState();
    const btn = chip.querySelector('button');
    const nameEl = chip.querySelector('.wkbl-cacct-name');
    if (nameEl && nameEl.textContent !== st.text) nameEl.textContent = st.text;
    if (btn && btn.title !== (st.title || '')) btn.title = st.title || '';
    chip.classList.toggle('wkbl-cacct-bad', !!st.bad);
    chip.classList.toggle('wkbl-cacct-bound', !!st.bound);
    chip.classList.toggle('wkbl-cacct-open', !!composer.open);
    paintComposerPillFree();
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
      chip.innerHTML = '<button class="wkbl-cacct-btn" type="button" aria-haspopup="menu"><span class="wkbl-cacct-name"></span><span class="wkbl-cacct-chev">' + ic('chevron-down', 11) + '</span></button>';
      pill.parentElement.insertBefore(chip, pill);
    }
    composer.chipEl = chip;
    paintComposerChip();
  }

  let bindComposerObservers = null;

  function scheduleComposerEnsure() {
    if (composerEnsureTimer) return;
    composerEnsureTimer = setTimeout(() => {
      composerEnsureTimer = null;
      ensureComposerChip();
      if (composerSessionId() !== composer.sessionId) refreshComposerSession(false).catch(() => {});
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
    refreshComposerBindings(true).then(() => { if (composer.open) renderComposerMenu(); }).catch(() => {});
    refreshComposerSession(true).catch(() => {});
    for (const id of allChannels()) refreshCredits(id).catch(() => {});
  }

  function toggleComposerMenu() {
    if (composer.open) closeComposerMenu(); else openComposerMenu();
  }

  function composerItemHtml(pid, account, selected, active, single, busy) {
    const cr = creditOf(pid, account.id);
    const st = accountBadge(pid, account);
    let extra = '';
    if (!single) {
      if (cr && !cr.error) extra += '<span class="wkbl-cacct-credit">' + fmtCredits(cr.total) + '</span>';
    }
    const kind = kindOf(pid);
    let tip = st.text;
    if (st.text === '\u767b\u5f55\u5931\u6548' || st.text === '\u5bc6\u94a5\u5df2\u8fc7\u671f') tip = authExpiredHint(kind, cr && cr.error);
    if (busy) tip = (tip ? tip + '\n' : '') + '\u6709\u4f1a\u8bdd\u6b63\u5728\u8fdb\u884c\u4e2d';
    const name = single ? (FULL[pid] || pid) : (account.name || account.id);
    const dead = (cr && cr.authExpired) || account.keyState === 'expired' || account.keyState === 'missing';
    const sigCls = (dead || st.cls !== 'ok') ? 'bad' : (busy ? 'busy' : 'ok');
    return '<button class="wkbl-cacct-item' + (selected ? ' is-on' : '') + (busy ? ' is-busy' : '') + (dead ? ' is-dead' : '') + '" type="button" data-cacct-pid="' + esc(pid) + '" data-cacct-id="' + esc(account.id) + '">' +
      accountSignalHtml(st, tip, sigCls) +
      '<span class="wkbl-cacct-item-name">' + esc(name) + '</span>' + extra +
      (active && single ? '<span class="wkbl-cacct-cur">\u5f53\u524d\u6a21\u578b</span>' : '') +
      '</button>';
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
    const activeAccountId = active ? effectiveAccountIdOf(active) : '';
    const busySet = busyAccountSet();
    const isOn = (pid, aid) => pid === active && aid === activeAccountId;
    let html = '<div class="wkbl-cacct-menu-head">\u672c\u4f1a\u8bdd\u4f7f\u7528\u8d26\u53f7</div>';
    for (const pf of platforms) {
      if (pf.id === IMAGE_TAB) continue;
      html += '<div class="wkbl-cacct-group"><div class="wkbl-cacct-group-title">' + esc(pf.label) + '</div>';
      for (const pid of pf.channels) {
        const ui = providerUi(pid);
        const accounts = providerAccounts(pid);
        if (ui.singleAccount) {
          if (accounts.length === 0) {
            html += '<div class="wkbl-cacct-empty">' + esc(FULL[pid] || pid) + ' \u00b7 \u672a\u767b\u5f55</div>';
          } else {
            const a = accounts[0];
            html += composerItemHtml(pid, a, isOn(pid, a.id), pid === active, true, busySet.has(pid + '\0' + a.id));
          }
          continue;
        }
        html += '<div class="wkbl-cacct-channel">' + esc(FULL[pid] || pid) +
          (pid === active ? '<span class="wkbl-cacct-cur">\u5f53\u524d\u6a21\u578b</span>' : '') + '</div>';
        if (accounts.length === 0) html += '<div class="wkbl-cacct-empty">\u6682\u65e0\u8d26\u53f7</div>';
        for (const a of accounts) html += composerItemHtml(pid, a, isOn(pid, a.id), pid === active, false, busySet.has(pid + '\0' + a.id));
      }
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
      if (cr && cr.authExpired) {
        setToast(kindOf(providerId) === 'opencode' ? '该渠道 API Key 已过期，请先在右侧「平台聚合」面板更新密钥' : '该账号登录已失效，请重新登录或选择其它账号', true);
        return;
      }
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
      if (sid) {
        const prev = composer.cache[sid] || {};
        composer.cache[sid] = {
          accounts: { ...composer.accounts },
          lastProviderId: composer.lastProviderId || prev.lastProviderId || '',
          lastModel: prev.lastModel || '',
        };
      }
      closeComposerMenu();
      syncExhaustedLabels();
      paintComposerChip();
    } catch (e) {
      setToast(String((e && e.message) || e), true);
    } finally {
      composer.busy = false;
    }
  }

  let composerSessionSeq = 0;
  async function refreshComposerSession(force) {
    const sid = composerSessionId();
    const changed = sid !== composer.sessionId;
    if (changed) {
      composer.sessionId = sid;
      composer.fetchedAt = 0;
      const known = accountsForSession(sid);
      composer.accounts = known ? { ...known.accounts } : {};
      composer.lastProviderId = known ? known.lastProviderId : '';
      syncExhaustedLabels();
      paintComposerChip();
      if (composer.open) renderComposerMenu();
      refreshComposerBindings(false).catch(() => {});
    }
    if (!force && !changed && sid === composer.sessionId && Date.now() - composer.fetchedAt < 8000) return;
    if (composer.loadingSession && composer.loadingSid === sid && !force) return;
    const seq = ++composerSessionSeq;
    composer.loadingSession = true;
    composer.loadingSid = sid;
    try {
      if (!sid) {
        // Brand-new conversation: no session id yet. Show (and edit) the
        // pending selection that the first request of the new session inherits.
        const r = await api('/api/session-account');
        if (seq !== composerSessionSeq || composerSessionId() !== '') return;
        composer.sessionId = '';
        composer.accounts = (r && r.pending && r.pending.accounts) || {};
        composer.lastProviderId = '';
        composer.fetchedAt = Date.now();
        syncExhaustedLabels();
        paintComposerChip();
        if (composer.open) renderComposerMenu();
        return;
      }
      const r = await api('/api/session-account?sessionId=' + encodeURIComponent(sid));
      if (seq !== composerSessionSeq || composerSessionId() !== sid) return;
      composer.sessionId = sid;
      composer.accounts = (r && r.accounts) || {};
      composer.lastProviderId = (r && r.lastProviderId) || '';
      composer.cache[sid] = {
        accounts: { ...composer.accounts },
        lastProviderId: composer.lastProviderId,
        lastModel: (r && r.lastModel) || '',
      };
      composer.fetchedAt = Date.now();
      syncExhaustedLabels();
      paintComposerChip();
      if (composer.open) renderComposerMenu();
    } catch (e) { /* bridge offline etc. */ } finally {
      if (seq === composerSessionSeq) composer.loadingSession = false;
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
        syncExhaustedLabels();
      }
    } catch (e) { /* ignore */ }
  }

  function composerTick() {
    if (document.visibilityState === 'hidden') return;
    if (bindComposerObservers) bindComposerObservers();
    ensureComposerChip();
    const sid = composerSessionId();
    if (sid !== composer.sessionId || Date.now() - composer.fetchedAt > 8000) {
      refreshComposerSession(false).catch(() => {});
    }
    if (composer.labels.length === 0 || Date.now() - composer.labelsAt > 5 * 60 * 1000) {
      ensureComposerLabels().then(() => paintComposerChip()).catch(() => {});
    }
    if (composer.open) {
      refreshComposerBindings(false).then(() => { if (composer.open) renderComposerMenu(); }).catch(() => {});
      renderComposerMenu();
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
    let lastRouteHref = location.href;
    const checkRouteChange = () => {
      if (location.href === lastRouteHref) return;
      lastRouteHref = location.href;
      if (composerSessionId() !== composer.sessionId) refreshComposerSession(false).catch(() => {});
    };
    try {
      for (const method of ['pushState', 'replaceState']) {
        const orig = history[method];
        if (typeof orig !== 'function' || orig.__wkblWrapped) continue;
        const wrapped = function (...args) {
          const out = orig.apply(this, args);
          setTimeout(checkRouteChange, 0);
          return out;
        };
        wrapped.__wkblWrapped = true;
        history[method] = wrapped;
      }
    } catch (e) { /* ignore */ }
    window.addEventListener('popstate', () => setTimeout(checkRouteChange, 0));
    // Scope DOM observers to the composer area only; observing the whole page
    // reacted to every chat stream update.
    const composerObserver = new MutationObserver(() => { scheduleComposerEnsure(); });
    const pillObserver = new MutationObserver(() => {
      paintComposerPillFree();
      if (composerSessionId() !== composer.sessionId) refreshComposerSession(false).catch(() => {});
      else paintComposerChip();
    });
    let composerObsTarget = null;
    let pillObsTarget = null;
    bindComposerObservers = () => {
      const composer = document.querySelector('.composer');
      if (composer && composer !== composerObsTarget) {
        composerObserver.disconnect();
        composerObserver.observe(composer, { childList: true, subtree: true });
        composerObsTarget = composer;
      } else if (!composer && composerObsTarget) {
        composerObserver.disconnect();
        composerObsTarget = null;
      }
      const pill = composer ? composer.querySelector('.model-pill') : null;
      if (pill && pill !== pillObsTarget) {
        pillObserver.disconnect();
        pillObserver.observe(pill, { childList: true, characterData: true, subtree: true });
        pillObsTarget = pill;
      } else if (!pill && pillObsTarget) {
        pillObserver.disconnect();
        pillObsTarget = null;
      }
    };
    bindComposerObservers();
    window.addEventListener('resize', () => { if (composer.open) renderComposerMenu(); if (openMenu) positionAcctMenu(); if (ctxOpen) positionCtxMenu(); syncPanelTop(); });
    window.addEventListener('scroll', () => { if (composer.open) renderComposerMenu(); }, true);
    composerTick();
    ensureComposerLabels().then(() => { paintComposerChip(); }).catch(() => {});
    refreshComposerBindings(true).catch(() => {});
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

  window.__wkblPanel = {
    isOpen() { return !collapsed; },
    open() { if (collapsed) setCollapsed(false); },
    close() { if (!collapsed) setCollapsed(true); },
    toggle() { setCollapsed(!collapsed); },
  };

  document.addEventListener('bkc:dock-open', (e) => {
    if (e.detail && e.detail !== 'wkbl' && !collapsed) setCollapsed(true);
  });

  if (!started) {
    started = true;
    syncDock();
    initComposer();
    document.addEventListener('click', (e) => {
      if (openMenu === null && !platformOpen && ctxOpen === null) return;
      const host = document.getElementById('wkbl-panel-host');
      if (host && e.target && host.contains(e.target)) return;
      openMenu = null;
      platformOpen = false;
      ctxOpen = null;
      render();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'hidden') poll().catch(() => {});
    });
    poll().catch(() => {});
    schedulePoll();
  }
})();
