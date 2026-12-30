(() => {
  if (window.__kcphPanelStarted) return;
  window.__kcphPanelStarted = true;

  const BASE = 'http://127.0.0.1:18930';
  const DEFAULT_REPO_URL = 'https://github.com/nullify-3599/better-kimi-codes';
  const HEADER_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/>' +
    '<rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 17.5h7"/><path d="M17.5 14v7"/></svg>';
  const GITHUB_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">' +
    '<path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>';
  const COMP_ICONS = {
    'usage-monitor': '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M2.5 13.5h11"/><path d="M4.5 13.5V8.5"/><path d="M8 13.5V4"/><path d="M11.5 13.5V6.5"/></svg>',
    'workbuddy-links': '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.8 9.2l2.4-2.4"/><path d="M8.6 4.6l1-1a2.5 2.5 0 013.6 3.6l-1 1"/><path d="M7.4 11.4l-1 1a2.5 2.5 0 01-3.6-3.6l1-1"/></svg>',
    'preview-plus': '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 8s2.4-4.2 6.5-4.2S14.5 8 14.5 8s-2.4 4.2-6.5 4.2S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="1.8"/></svg>',
    'capability-viewer': '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2l5.5 3L8 8.2 2.5 5.2 8 2.2z"/><path d="M2.5 8.6l5.5 3 5.5-3"/><path d="M2.5 11.6l5.5 3 5.5-3"/></svg>',
  };
  const BKC_ICON_PATHS = {
    close: '<path d="M18 6 6 18M6 6l12 12"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
    'chevron-down': '<path d="m6 9 6 6 6-6"/>',
    'chevron-up': '<path d="m18 15-6-6-6 6"/>',
    'chevron-right': '<path d="m9 18 6-6-6-6"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    'panel-right': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
    sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3"/><path d="M1 14h6M9 8h6M17 16h6"/>',
  };
  function bkcIc(name, size) {
    const p = BKC_ICON_PATHS[name] || '';
    const sz = size || 16;
    return '<svg class="bkc-ic" viewBox="0 0 24 24" width="' + sz + '" height="' + sz + '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  }
  window.__bkcIcon = bkcIc;
  const COMP_ENTRY_ICONS = {
    'workbuddy-links': 'panel-right',
    'preview-plus': 'sliders',
  };
  const COMP_ENTRY_TITLES = {
    'workbuddy-links': '打开 / 收起平台聚合面板',
    'preview-plus': '打开 / 收起增强预览设置',
  };
  function panelOpenState(id) {
    try {
      if (id === 'workbuddy-links') return !!(window.__wkblPanel && window.__wkblPanel.isOpen && window.__wkblPanel.isOpen());
      if (id === 'preview-plus') return !!(window.__pvppSettings && window.__pvppSettings.isOpen && window.__pvppSettings.isOpen());
    } catch { /* ignore */ }
    return false;
  }
  function toggleComponentPanel(id) {
    const api = id === 'workbuddy-links' ? window.__wkblPanel : (id === 'preview-plus' ? window.__pvppSettings : null);
    if (!api || typeof api.toggle !== 'function') {
      setNote('面板尚未加载：请重启该组件或按 Ctrl+R 重载客户端', 4500);
      lastSig = '';
      renderPopover();
      return false;
    }
    api.toggle();
    return true;
  }
  const COMP_ICON_FALLBACK = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="11" rx="2.5"/><path d="M5.5 8h5M8 5.5v5" stroke-linecap="round"/></svg>';

  let token = '';
  let status = null;
  let online = false;
  let lastError = '';
  let popoverOpen = false;
  let lastSig = '';
  let checking = false;
  let updateInfo = null;
  let apply = { running: false, target: '', startedAt: 0, error: '', phase: '' };
  const busy = new Set();
  let noteText = '';
  let noteAt = 0;
  let autoChecked = false;
  let refreshing = false;
  let pollTimer = null;

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function setNote(text, ms) {
    noteText = text || '';
    noteAt = text ? Date.now() + (ms || 4000) : 0;
  }

  async function fetchToken() {
    const res = await fetch(BASE + '/api/panel-token', { cache: 'no-store' });
    if (!res.ok) throw new Error('better-kimi-codes HTTP ' + res.status);
    const data = await res.json();
    if (!data || typeof data.token !== 'string') throw new Error('无效的令牌响应');
    token = data.token;
  }

  async function api(path, options) {
    if (!token) await fetchToken();
    const opts = options || {};
    const run = () => fetch(BASE + path, {
      method: opts.method || 'GET',
      cache: 'no-store',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + token,
        ...(opts.headers || {}),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
    let res = await run();
    if (res.status === 401) {
      await fetchToken();
      res = await run();
    }
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = { ok: false, error: text || ('HTTP ' + res.status) }; }
    if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
    return data;
  }

  function updateBadge() {
    const btn = document.getElementById('kcph-ch-toggle');
    if (!btn) return;
    btn.classList.toggle('kcph-open', popoverOpen);
    btn.classList.toggle('kcph-has-update', !!(updateInfo && updateInfo.hasUpdate));
    const title = popoverOpen
      ? '收起 better-kimi-codes'
      : (updateInfo && updateInfo.hasUpdate ? 'better-kimi-codes（有新版本 v' + updateInfo.latest + '）' : 'better-kimi-codes');
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.setAttribute('aria-expanded', popoverOpen ? 'true' : 'false');
  }

  function schedulePoll() {
    if (pollTimer) clearTimeout(pollTimer);
    const delay = apply.running ? 700 : (popoverOpen ? 3000 : 6000);
    pollTimer = setTimeout(() => { refreshStatus(); }, delay);
  }

  async function refreshStatus() {
    if (refreshing) return;
    refreshing = true;
    try {
      const data = await api('/api/status');
      if (data && data.ok) {
        status = data;
        online = true;
        lastError = '';
        if (apply.running) {
          if (String(data.version) === apply.target) {
            apply.running = false;
            apply.error = '';
            setNote('更新完成，正在刷新页面…', 6000);
            refreshing = false;
            updateBadge();
            renderPopover();
            setTimeout(() => { try { location.reload(); } catch { /* ignore */ } }, 700);
            return;
          }
          const result = data.update && data.update.lastResult;
          if (result && typeof result.at === 'number' && result.at >= apply.startedAt - 3000 && result.ok === false) {
            apply.running = false;
            apply.error = String(result.error || '更新失败');
          } else if (data.update && data.update.state === 'error') {
            apply.running = false;
            apply.error = String(data.update.message || '更新失败');
          } else if (Date.now() - apply.startedAt > 120000) {
            apply.running = false;
            apply.error = '更新超时，请查看 ~/.kimi-code/better-kimi-codes/logs/update.log';
          } else if (data.update && data.update.message) {
            apply.phase = data.update.message;
          }
        }
      } else {
        online = false;
        lastError = '返回数据异常';
      }
    } catch (error) {
      online = false;
      lastError = String((error && error.message) || error);
      if (apply.running && Date.now() - apply.startedAt > 120000) {
        apply.running = false;
        apply.error = '更新超时，请查看 ~/.kimi-code/better-kimi-codes/logs/update.log';
      }
    } finally {
      refreshing = false;
    }
    updateBadge();
    renderPopover();
    schedulePoll();
  }

  async function checkUpdate(silent) {
    if (checking) return;
    checking = true;
    if (!silent) setNote('');
    renderPopover();
    try {
      const data = await api('/api/update/check');
      if (data && data.ok) {
        updateInfo = {
          hasUpdate: data.hasUpdate === true,
          latest: data.latest || '',
          current: data.current || '',
          error: '',
        };
        if (!silent && !updateInfo.hasUpdate) setNote('');
      } else if (!silent) {
        updateInfo = { hasUpdate: false, latest: '', current: status ? status.version : '', error: (data && data.error) || '检查失败' };
      }
    } catch (error) {
      if (!silent) {
        updateInfo = { hasUpdate: false, latest: '', current: status ? status.version : '', error: String((error && error.message) || error) };
      }
    } finally {
      checking = false;
    }
    updateBadge();
    renderPopover();
  }

  async function applyUpdate() {
    if (!updateInfo || !updateInfo.hasUpdate || apply.running) return;
    apply = { running: true, target: updateInfo.latest, startedAt: Date.now(), error: '', phase: '准备更新…' };
    renderPopover();
    try {
      const res = await api('/api/update/apply', { method: 'POST', body: {} });
      if (!res || res.ok === false) throw new Error((res && res.error) || '启动更新失败');
      schedulePoll();
      setTimeout(() => { refreshStatus(); }, 500);
    } catch (error) {
      apply.running = false;
      apply.error = String((error && error.message) || error);
      renderPopover();
    }
  }

  async function componentAction(id, action, extra) {
    const key = id + ':' + action;
    if (busy.has(key)) return;
    busy.add(key);
    renderPopover();
    try {
      const res = await api('/api/component/' + id + '/' + action, { method: 'POST', body: extra || {} });
      if (res && res.ok === false) {
        setNote(res.error || '操作失败', 5000);
        renderPopover();
        return;
      }
      if (action === 'enabled') {
        setNote(extra && extra.enabled ? '已启用，正在刷新页面…' : '已停用，正在刷新页面…', 5000);
        renderPopover();
        setTimeout(() => { try { location.reload(); } catch { /* ignore */ } }, 600);
        return;
      }
    } catch (error) {
      setNote(String((error && error.message) || error), 6000);
    } finally {
      busy.delete(key);
    }
    await refreshStatus();
  }

  function ensureHeaderToggle() {
    const container = document.querySelector('.chat-header .ch-toggles') || document.querySelector('.ch-toggles');
    let btn = document.getElementById('kcph-ch-toggle');
    if (!container) {
      if (btn) btn.remove();
      if (popoverOpen) closePopover();
      return;
    }
    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'kcph-ch-toggle';
      btn.type = 'button';
      btn.className = 'kcph-ch-toggle';
      btn.innerHTML = HEADER_ICON;
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        popoverOpen = !popoverOpen;
        lastSig = '';
        if (popoverOpen) {
          document.dispatchEvent(new CustomEvent('bkc:popover-open', { detail: 'hub' }));
          refreshStatus();
          if (!autoChecked) {
            autoChecked = true;
            setTimeout(() => { checkUpdate(true); }, 300);
          }
        }
        updateBadge();
        renderPopover();
        schedulePoll();
      });
    }
    if (btn.parentElement !== container) container.appendChild(btn);
    updateBadge();
  }

  function closePopover() {
    if (!popoverOpen) return;
    popoverOpen = false;
    lastSig = '';
    updateBadge();
    renderPopover();
    schedulePoll();
  }

  function buildHtml() {
    const ver = status ? status.version : '';
    const repoUrl = (status && status.repoUrl) || DEFAULT_REPO_URL;
    let html = '<div class="kcph-head">' +
      '<span class="kcph-title">better-kimi-codes</span>' +
      (ver ? '<span class="kcph-ver">' + esc(ver) + '</span>' : '') +
      '<a class="kcph-github" data-act="repo" href="' + esc(repoUrl) + '" target="_blank" rel="noreferrer" title="打开 GitHub 仓库" aria-label="GitHub 仓库">' + GITHUB_ICON + '</a>' +
      '<button class="kcph-close" type="button" data-act="close" title="关闭面板" aria-label="关闭面板">' + bkcIc('close', 14) + '</button></div>';

    if (!online) {
      html += '<div class="kcph-offline">未连接管理服务 <code>127.0.0.1:18930</code>' +
        (lastError ? '（' + esc(lastError) + '）' : '') +
        '：启动或重载 Kimi Code 后会自动拉起。</div>';
      return html;
    }

    html += '<div class="kcph-update">';
    if (apply.running) {
      html += '<div class="kcph-msg">' + esc(apply.phase || '正在更新…') + ' → v' + esc(apply.target) + '</div>';
    } else if (apply.error) {
      html += '<div class="kcph-msg err">更新失败：' + esc(apply.error) + '</div>';
    } else if (checking) {
      html += '<div class="kcph-msg checking">正在检查更新…</div>';
    } else if (updateInfo && updateInfo.error) {
      html += '<div class="kcph-msg err">检查失败：' + esc(updateInfo.error) + '</div>';
    } else if (updateInfo && updateInfo.hasUpdate) {
      html += '<div class="kcph-msg ok">发现新版本 v' + esc(updateInfo.latest) + '</div>';
    } else if (updateInfo) {
      html += '<div class="kcph-msg latest">已是最新版本</div>';
    }
    if (noteText) html += '<div class="kcph-msg">' + esc(noteText) + '</div>';
    html += '<div class="kcph-update-row">';
    if (apply.running) {
      html += '<button class="kcph-btn" disabled>更新中…</button>';
    } else if (updateInfo && updateInfo.hasUpdate && !checking) {
      html += '<button class="kcph-btn primary" data-act="apply-update">更新到 v' + esc(updateInfo.latest) + '</button>';
      html += '<button class="kcph-btn" data-act="check-update">重新检查</button>';
    } else {
      html += '<button class="kcph-btn" data-act="check-update"' + (checking ? ' disabled' : '') + '>检查更新</button>';
    }
    html += '</div></div>';

    const comps = (status && status.components) || [];
    html += '<div class="kcph-list">';
    for (const c of comps) {
      const enabled = c.enabled !== false;
      const keyBase = esc(c.id);
      const entryIcon = COMP_ENTRY_ICONS[c.id];
      const entryOpen = entryIcon ? panelOpenState(c.id) : false;
      html += '<div class="kcph-comp' + (enabled ? '' : ' off') + '">' +
        '<div class="kcph-comp-row">' +
          '<span class="kcph-comp-ic">' + (COMP_ICONS[c.id] || COMP_ICON_FALLBACK) + '</span>' +
          '<span class="kcph-comp-name">' + esc(c.name || c.id) + '</span>' +
          (c.version ? '<span class="kcph-comp-ver">v' + esc(c.version) + '</span>' : '') +
          '<label class="kcph-switch" title="' + (enabled ? '停用' : '启用') + '">' +
            '<input type="checkbox" data-act="enabled" data-id="' + keyBase + '"' +
              (enabled ? ' checked' : '') + (busy.has(c.id + ':enabled') ? ' disabled' : '') + '>' +
            '<span></span></label>' +
        '</div>' +
        '<div class="kcph-comp-row sub">' +
          (entryIcon
            ? '<button class="kcph-entry' + (entryOpen ? ' on' : '') + '" type="button" data-act="open-panel" data-id="' + keyBase + '"' +
              (!enabled ? ' disabled' : '') + ' title="' + esc(COMP_ENTRY_TITLES[c.id] || '') + '" aria-label="' + esc(COMP_ENTRY_TITLES[c.id] || '') + '">' + bkcIc(entryIcon, 15) + '</button>'
            : '') +
          '<span class="kcph-comp-actions">' +
            '<button class="kcph-mini" data-act="restart" data-id="' + keyBase + '"' + (!enabled ? ' disabled' : '') + '>重启组件</button>' +
          '</span>' +
        '</div></div>';
    }
    html += '</div>';
    return html;
  }

  function positionPopover(pop) {
    const btn = document.getElementById('kcph-ch-toggle');
    if (!pop || !btn) return;
    const rect = btn.getBoundingClientRect();
    const width = 320;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width));
    const top = Math.max(8, Math.round(rect.bottom + 8));
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
    pop.style.width = width + 'px';
  }

  let posTrackRaf = 0;
  function trackPopoverPosition() {
    if (!popoverOpen) return;
    if (posTrackRaf) cancelAnimationFrame(posTrackRaf);
    const start = performance.now();
    const step = () => {
      const pop = document.getElementById('kcph-popover');
      if (!popoverOpen || !pop) { posTrackRaf = 0; return; }
      pop.classList.add('kcph-pos-tracking');
      positionPopover(pop);
      if (performance.now() - start < 320) {
        posTrackRaf = requestAnimationFrame(step);
      } else {
        pop.classList.remove('kcph-pos-tracking');
        posTrackRaf = 0;
      }
    };
    posTrackRaf = requestAnimationFrame(step);
  }

  function renderPopover() {
    let pop = document.getElementById('kcph-popover');
    if (!popoverOpen) {
      if (pop) pop.remove();
      lastSig = '';
      return;
    }
    const btn = document.getElementById('kcph-ch-toggle');
    if (!btn) {
      popoverOpen = false;
      if (pop) pop.remove();
      return;
    }
    if (!pop) {
      pop = document.createElement('div');
      pop.id = 'kcph-popover';
      pop.classList.add('bkc-skin');
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', 'better-kimi-codes');
      pop.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const t = ev.target && ev.target.closest ? ev.target.closest('[data-act]') : null;
        if (!t) return;
        const act = t.getAttribute('data-act');
        if (act === 'close') { closePopover(); return; }
        if (act === 'check-update') { checkUpdate(false); return; }
        if (act === 'apply-update') { applyUpdate(); return; }
        if (act === 'restart') {
          ev.preventDefault();
          const id = t.getAttribute('data-id');
          componentAction(id, act).catch(() => {});
          return;
        }
        if (act === 'open-panel') {
          ev.preventDefault();
          const id = t.getAttribute('data-id');
          if (toggleComponentPanel(id)) {
            lastSig = '';
            renderPopover();
            trackPopoverPosition();
          }
          return;
        }
      });
      pop.addEventListener('change', (ev) => {
        const t = ev.target;
        if (!t || t.getAttribute('data-act') !== 'enabled') return;
        const id = t.getAttribute('data-id');
        componentAction(id, 'enabled', { enabled: t.checked }).catch(() => {});
      });
      document.body.appendChild(pop);
    }
    positionPopover(pop);

    const sig = JSON.stringify({
      status, online, lastError, checking, updateInfo, apply,
      busy: Array.from(busy), note: noteText,
      panels: [panelOpenState('workbuddy-links'), panelOpenState('preview-plus')],
    });
    if (sig === lastSig && pop.innerHTML) return;
    lastSig = sig;
    pop.innerHTML = buildHtml();
  }

  // Capture phase: right-dock panels may re-render their DOM inside a click
  // handler, detaching the clicked node before the event bubbles to document.
  // Record whether the click started inside our own UI while the path is intact.
  const IN_OWN_UI = '#kcph-popover, #kcph-ch-toggle, #pvpp-settings-host, #wkbl-panel-host';
  let clickInOwnUi = false;
  document.addEventListener('click', (e) => {
    const t = e.target;
    clickInOwnUi = !!(t && t.closest && t.closest(IN_OWN_UI));
  }, true);
  document.addEventListener('click', (e) => {
    if (!popoverOpen) return;
    if (clickInOwnUi) return;
    const t = e.target;
    if (t && t.closest && t.closest(IN_OWN_UI)) return;
    closePopover();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePopover();
  });
  document.addEventListener('bkc:popover-open', (e) => {
    if (e.detail !== 'hub' && popoverOpen) closePopover();
  });
  window.addEventListener('resize', () => {
    if (popoverOpen) { lastSig = ''; renderPopover(); }
  });

  const tick = () => {
    ensureHeaderToggle();
    renderPopover();
    if (noteText && Date.now() > noteAt) {
      noteText = '';
      lastSig = '';
      renderPopover();
    }
  };
  document.addEventListener('bkc:dock-open', trackPopoverPosition);
  document.addEventListener('bkc:dock-toggle', trackPopoverPosition);
  window.addEventListener('resize', trackPopoverPosition);
  setInterval(tick, 1000);
  tick();
  refreshStatus();
  setTimeout(() => {
    if (!autoChecked) {
      autoChecked = true;
      checkUpdate(true);
    }
  }, 2500);
})();
