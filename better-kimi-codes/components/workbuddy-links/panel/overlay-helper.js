// Runs inside Kimi Code's model-picker overlay page (browser-overlay.html).
// The composer account chip asks it to switch the active model provider, so
// picking an account from another platform also moves the model picker there.
(() => {
  if (window.__wkblOverlayHelper) return;
  window.__wkblOverlayHelper = true;
  const CMD_KEY = 'wkbl.overlay.cmd';
  const HIDE_RECENT_CSS = '.mqs-recent-scroll,.mqm-recent-scroll,.mqs-label:has(+ .mqs-recent-scroll),.mqm-label:has(+ .mqm-recent-scroll),.mqs-recent-scroll + .mqs-list,.mqm-recent-scroll + .mqm-divider{display:none !important;}';
  // 新版客户端模型行改成两行（模型名 + 供应商副标题）。本插件已隐藏「最近使用」，
  // 当前供应商分组又有分组标题，副标题纯属重复，收起为单行保持原版紧凑样式。
  const SINGLE_LINE_CSS = '.mqm.browser-overlay-model-menu .mqm-provider{display:none !important;}'
    + '.mqm.browser-overlay-model-menu .mqm-row--two-line{height:var(--mqm-row-height);padding-top:0;padding-bottom:0;align-items:center;}'
    + '.mqm.browser-overlay-model-menu .mqm-row--two-line .mqm-trailing-icon{margin-top:0;}';
  // 浮层菜单默认带 scale(.97)+translateY(2px) 弹出过渡，文字会在 160ms 内
  // 缩放重排，观感像内容突然跳动；改为就地淡入，位置尺寸始终不变。
  const NO_POP_ANIM_CSS = '.browser-overlay-menu,.browser-overlay-menu.is-presented,.browser-overlay-menu.is-closing{transform:none !important;transition:opacity var(--duration-fast,.12s) var(--ease-out,cubic-bezier(.16,1,.3,1)) !important;will-change:opacity;}';
  // 模型选择浮层根元素同时带 .mqm 和 .browser-overlay-model-menu；默认固定
  // 240px 会把模型名截断，改为按内容自适应宽度，由脚本按窗口可用空间限宽。
  // 模型名后的倍率 / FREE 拆成独立元素右对齐。
  const WIDE_MENU_CSS = '.mqm.browser-overlay-model-menu{width:max-content;min-width:240px;max-width:calc(100vw - 16px);}'
    + '.mqm.browser-overlay-model-menu .wkbl-ov-split{display:flex;align-items:center;gap:20px;min-width:0;}'
    + '.mqm.browser-overlay-model-menu .wkbl-ov-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}'
    + '.mqm.browser-overlay-model-menu .wkbl-ov-mult{flex:none;font-size:var(--text-xs,12px);color:var(--color-text-muted);white-space:nowrap;font-variant-numeric:tabular-nums;}'
    + '.mqm.browser-overlay-model-menu .wkbl-ov-mult.free{color:#ff3849;font-weight:600;}'
    + '.mqm.browser-overlay-model-menu .mqm-row:has(.wkbl-ov-mult.free.exhausted){background:color-mix(in srgb,#ff3849 14%,transparent);}'
    + '.mqm.browser-overlay-model-menu .mqm-row:has(.wkbl-ov-mult.free.exhausted):hover{background:var(--color-hover);}'
    + '.mqm.browser-overlay-model-menu .mqm-row:has(.wkbl-ov-mult.free.exhausted) .mqm-name{color:#e0344a;}'
    + '.mqm.browser-overlay-model-menu .wkbl-ov-mult.free.exhausted{color:#fff;background:#ff3849;padding:1px 5px;border-radius:999px;line-height:1.4;}'
    + '.mqm.browser-overlay-model-menu .mqm-row[aria-checked="true"],'
    + '.mqm.browser-overlay-model-menu .mmo:has(.mmo-check){background:color-mix(in srgb,var(--color-accent,#1783ff) 14%,transparent);}'
    + '.mqm.browser-overlay-model-menu .mqm-row[aria-checked="true"]:hover,'
    + '.mqm.browser-overlay-model-menu .mmo:has(.mmo-check):hover{background:color-mix(in srgb,var(--color-accent,#1783ff) 20%,transparent);}'
    + '.mqm.browser-overlay-model-menu .mqm-row[aria-checked="true"] .mqm-name,'
    + '.mqm.browser-overlay-model-menu .mqm-row[aria-checked="true"] .mqm-solo-name,'
    + '.mqm.browser-overlay-model-menu .mmo:has(.mmo-check) .mmo-label{color:var(--color-accent,#1783ff);}'
    + '.mqm.browser-overlay-model-menu [aria-checked="true"] > .mqm-trailing-icon,'
    + '.mqm.browser-overlay-model-menu .mmo-check{display:none !important;}'
    + '.mqm.browser-overlay-model-menu.wkbl-flyout-left .mqm-flyout{left:auto !important;right:calc(100% + 4px) !important;}';
  const injectStyle = () => {
    if (document.getElementById('wkbl-hide-recent-css')) return;
    const style = document.createElement('style');
    style.id = 'wkbl-hide-recent-css';
    style.textContent = HIDE_RECENT_CSS + SINGLE_LINE_CSS + NO_POP_ANIM_CSS + WIDE_MENU_CSS;
    (document.head || document.documentElement).appendChild(style);
  };
  if (document.head) injectStyle();
  else document.addEventListener('DOMContentLoaded', injectStyle, { once: true });

  const MULT_RE = /^(.*)\s*·\s*(FREE|\d+(?:\.\d+)?\s*[×xX])$/;
  function decorateOverlayRows() {
    const menu = document.querySelector('.mqm.browser-overlay-model-menu');
    if (!menu) return;
    for (const el of menu.querySelectorAll('.mqm-name')) {
      if (el.querySelector('.wkbl-ov-mult')) continue;
      if (el.querySelector('.mqm-match')) continue;
      if (el.classList.contains('wkbl-ov-split')) el.classList.remove('wkbl-ov-split');
      const text = (el.textContent || '').trim();
      const m = MULT_RE.exec(text);
      if (!m) continue;
      const name = m[1].trim();
      const mult = m[2].replace(/\s+/g, '');
      if (!name) continue;
      el.textContent = '';
      const nameSpan = document.createElement('span');
      nameSpan.className = 'wkbl-ov-name';
      nameSpan.textContent = name;
      const multSpan = document.createElement('span');
      multSpan.className = 'wkbl-ov-mult' + (mult === 'FREE' ? ' free' : '');
      multSpan.textContent = mult;
      el.appendChild(nameSpan);
      el.appendChild(multSpan);
      el.classList.add('wkbl-ov-split');
    }
    markExhausted(menu);
  }

  const EXHAUSTED_KEY = 'wkbl.free.exhausted';
  let exhaustedNames = new Set();
  let exhaustedRaw = '';
  function readExhausted() {
    let raw = '';
    try { raw = localStorage.getItem(EXHAUSTED_KEY) || ''; } catch (e) { return; }
    if (raw === exhaustedRaw) return;
    exhaustedRaw = raw;
    const next = new Set();
    try {
      const data = JSON.parse(raw || '{}');
      const items = data && Array.isArray(data.items) ? data.items : [];
      for (const it of items) {
        const label = String((it && it.label) || '').trim();
        if (!label) continue;
        next.add(label);
        const name = label.replace(/\s*·\s*FREE$/i, '').trim();
        if (name) next.add(name);
      }
    } catch (e) { /* ignore */ }
    exhaustedNames = next;
  }

  function markExhausted(menu) {
    if (!menu) return;
    readExhausted();
    for (const row of menu.querySelectorAll('.mqm-row')) {
      const split = row.querySelector('.wkbl-ov-split');
      const mult = split ? split.querySelector('.wkbl-ov-mult.free') : null;
      const nameEl = split ? split.querySelector('.wkbl-ov-name') : null;
      const name = nameEl ? (nameEl.textContent || '').trim() : '';
      const on = !!mult && !!name && (exhaustedNames.has(name) || exhaustedNames.has(name + ' · FREE'));
      if (mult) {
        mult.classList.toggle('exhausted', on);
        const label = on ? 'GONE' : 'FREE';
        if (mult.textContent !== label) mult.textContent = label;
      }
    }
  }

  // 宿主给浮层窗口的宽度按 240px 菜单计算：菜单左侧固定 256px（留给 200px
  // 供应商子弹窗），右侧另有 256px 余量。菜单加宽后占用右侧余量，所以宽度
  // 上限是窗口宽 - 菜单左边距 - 8，并把供应商子弹窗强制翻到左侧。
  // 面板最小宽度 300px，模型名与倍率之间由 CSS gap 保证至少 20px 间距。
  const MIN_MENU_WIDTH = 300;
  function fitModelMenu() {
    const menu = document.querySelector('.mqm.browser-overlay-model-menu');
    if (!menu) return;
    const rawLeft = parseFloat(menu.style.left || '');
    if (!Number.isFinite(rawLeft)) return;
    const viewport = window.innerWidth || 0;
    if (!viewport) return;
    const prevWidth = menu.style.width;
    const prevMax = menu.style.maxWidth;
    menu.style.maxWidth = 'none';
    menu.style.width = 'max-content';
    const contentWidth = menu.getBoundingClientRect().width;
    // 宿主给模型菜单窗口在右侧预留 240 菜单 + 244 子弹窗余量；左侧空间足够时
    // 把供应商子弹窗翻到左侧，菜单可用满右侧余量；否则限制在 280px 内，
    // 保证右侧 200px 子弹窗仍落在窗口内。
    const canFlipLeft = rawLeft >= 216;
    const room = Math.max(240, Math.floor(viewport - rawLeft - 8));
    const maxWidth = canFlipLeft ? room : Math.min(room, 280);
    const target = Math.min(Math.max(contentWidth, MIN_MENU_WIDTH), maxWidth);
    const nextWidth = Math.floor(target) + 'px';
    const nextMax = Math.floor(maxWidth) + 'px';
    menu.style.width = nextWidth !== prevWidth ? nextWidth : prevWidth;
    menu.style.maxWidth = nextMax !== prevMax ? nextMax : prevMax;
    menu.classList.toggle('wkbl-flyout-left', target > 240 && canFlipLeft);
  }
  const scheduleFitMenu = () => {
    if (window.__wkblFitMenuQueued) return;
    window.__wkblFitMenuQueued = true;
    requestAnimationFrame(() => {
      window.__wkblFitMenuQueued = false;
      try {
        decorateOverlayRows();
        markExhausted(document.querySelector('.mqm.browser-overlay-model-menu'));
        fitModelMenu();
      } catch (e) { /* ignore */ }
    });
  };
  try {
    const menuObserver = new MutationObserver(scheduleFitMenu);
    const startObserve = () => {
      if (!document.body) return;
      menuObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
    };
    if (document.body) startObserve();
    else document.addEventListener('DOMContentLoaded', startObserve, { once: true });
    window.addEventListener('resize', scheduleFitMenu);
    setInterval(scheduleFitMenu, 400);
  } catch (e) { /* ignore */ }

  // 模型选择浮层是常驻的独立窗口，主窗口 Ctrl+R 不会刷新它；轮询自身脚本，
  // 发现插件更新后自动重载，避免必须完全退出 Kimi Code 才能生效。
  const SELF_URL = (() => {
    try { return new URL(document.currentScript.src, location.href).href; } catch (e) { return ''; }
  })();
  if (SELF_URL && typeof fetch === 'function') {
    (async () => {
      let baseline = '';
      try {
        const res = await fetch(SELF_URL, { cache: 'no-store' });
        if (res.ok) baseline = await res.text();
      } catch (e) { return; }
      if (!baseline) return;
      setInterval(async () => {
        try {
          const res = await fetch(SELF_URL, { cache: 'no-store' });
          if (!res.ok) return;
          const text = await res.text();
          if (text && text !== baseline) location.reload();
        } catch (e) { /* ignore */ }
      }, 4000);
    })();
  }
  let lastId = '';
  let channel = null;
  try { channel = new BroadcastChannel('wkbl-overlay'); } catch (e) { /* optional */ }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(fn, timeoutMs, stepMs) {
    const end = Date.now() + (timeoutMs || 1500);
    while (Date.now() < end) {
      const value = fn();
      if (value) return value;
      await sleep(stepMs || 50);
    }
    return null;
  }

  function providerRow(menu, label) {
    const rows = Array.from(menu.querySelectorAll('.mqm-flyout .mqm-row'));
    return rows.find((el) => {
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      return text === label || (label !== '' && text.includes(label));
    }) || null;
  }

  async function selectProvider(providerId, providerLabel) {
    const menu = await waitFor(() => document.querySelector('.browser-overlay-model-menu'), 1800, 50);
    if (!menu) return { ok: false, error: 'model menu not open' };
    const label = String(providerLabel || '').trim();
    let row = providerRow(menu, label);
    if (!row) {
      const action = menu.querySelector('[data-row-key="action:provider"]');
      if (!action) return { ok: false, error: 'provider action row missing' };
      action.click();
      row = await waitFor(() => providerRow(menu, label), 1400, 40);
    }
    if (!row) return { ok: false, error: 'provider row missing: ' + label };
    row.click();
    return { ok: true, providerId };
  }

  async function handleCommand(cmd) {
    if (!cmd || typeof cmd !== 'object') return;
    const id = String(cmd.id || '');
    if (!id || id === lastId) return;
    lastId = id;
    try { localStorage.removeItem(CMD_KEY); } catch (e) { /* ignore */ }
    if (cmd.type !== 'select-provider') return;
    const result = await selectProvider(cmd.providerId, cmd.providerLabel);
    try {
      const payload = { type: 'wkbl-select-provider-result', id, ...result };
      localStorage.setItem('wkbl.overlay.result', JSON.stringify(payload));
      if (channel) channel.postMessage(payload);
    } catch (e) { /* ignore */ }
  }

  if (channel) {
    channel.onmessage = (ev) => { handleCommand(ev && ev.data).catch(() => {}); };
  }
  // Polling fallback in case BroadcastChannel is not shared between the two
  // renderer documents.
  setInterval(() => {
    try {
      const raw = localStorage.getItem(CMD_KEY);
      if (!raw) return;
      const cmd = JSON.parse(raw);
      handleCommand(cmd).catch(() => {});
    } catch (e) { /* ignore */ }
  }, 120);
})();
