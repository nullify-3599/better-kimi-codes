(() => {
  if (window.__pvppStarted) return;
  window.__pvppStarted = true;

  const BASE = 'http://127.0.0.1:18933';

  let token = '';
  let toastEl = null;
  let toastTimer = null;
  let pickerEl = null;
  let nativeApi = null;

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function baseName(p) {
    return String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(p || '');
  }

  async function fetchToken() {
    const res = await fetch(BASE + '/api/panel-token', { cache: 'no-store' });
    if (!res.ok) throw new Error('preview bridge HTTP ' + res.status);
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
    if (!res.ok || (data && data.ok === false)) {
      const msg = (data && (data.error || data.message)) || ('HTTP ' + res.status);
      const err = new Error(String(msg));
      err.code = data && data.code;
      throw err;
    }
    return data;
  }

  // ------------------------------------------------------ Kimi Code session cwd
  function kimiPinia() {
    try {
      const el = document.querySelector('#app');
      const app = el && el.__vue_app__;
      return (app && app.config && app.config.globalProperties && app.config.globalProperties.$pinia) || null;
    } catch { return null; }
  }
  function currentContext() {
    const out = { cwd: '', roots: [] };
    const addRoot = (v) => {
      if (typeof v === 'string' && v.trim() && !out.roots.includes(v.trim())) out.roots.push(v.trim());
    };
    try {
      const pinia = kimiPinia();
      const stores = pinia && pinia._s ? pinia._s : null;
      if (stores) {
        const ss = stores.get('kimi.sessions');
        if (ss && Array.isArray(ss.sessions)) {
          const active = ss.activeSessionId ? ss.sessions.find((x) => x && x.id === ss.activeSessionId) : null;
          if (active && typeof active.cwd === 'string') out.cwd = active.cwd;
        }
        const ws = stores.get('kimi.workspaces');
        if (ws) {
          const list = Array.isArray(ws.workspaces) ? ws.workspaces : (Array.isArray(ws.items) ? ws.items : []);
          const activeWs = list.find((w) => w && w.id === ws.activeWorkspaceId) || null;
          for (const w of [activeWs, ...list]) {
            if (!w || typeof w !== 'object') continue;
            addRoot(w.root);
            addRoot(w.path);
            addRoot(w.cwd);
            if (Array.isArray(w.additionalDirs)) for (const d of w.additionalDirs) addRoot(d);
            if (Array.isArray(w.additionalRoots)) for (const d of w.additionalRoots) addRoot(d);
          }
        }
      }
    } catch { /* fallback to projects.json in bridge */ }
    if (out.cwd) addRoot(out.cwd);
    return out;
  }

  // ------------------------------------------------------ Kimi Code native preview
  // The official desktop app provides a panel API object under a Symbol("panelApi")
  // provide key; its openFile({path, line}) opens the built-in file preview tab
  // (the same preview used by the Files panel, diffs and file cards).
  function provideRoots() {
    const roots = [];
    const add = (obj) => {
      if (obj && typeof obj === 'object' && !roots.includes(obj)) roots.push(obj);
    };
    const addChain = (inst) => {
      let depth = 0;
      while (inst && depth < 30) {
        add(inst.provides);
        inst = inst.parent;
        depth += 1;
      }
    };
    try {
      const el = document.querySelector('#app');
      const app = el && el.__vue_app__;
      if (app) {
        add(app._context && app._context.provides);
        addChain(app._instance);
        const rootEl = app._container || el;
        if (rootEl && rootEl._vnode && rootEl._vnode.component) addChain(rootEl._vnode.component);
      }
      if (el && el._vnode && el._vnode.component) addChain(el._vnode.component);
      const probes = [el, document.querySelector('.chat'), document.querySelector('.a-msg'), document.querySelector('.con'), document.body];
      for (const node of probes) {
        addChain(node && node.__vueParentComponent);
      }
    } catch { /* ignore */ }
    return roots;
  }

  function findPanelApis() {
    const primary = [];
    const fallback = [];
    const seen = new Set();
    for (const root of provideRoots()) {
      let obj = root;
      let depth = 0;
      while (obj && depth < 8) {
        let keys = [];
        try { keys = Reflect.ownKeys(obj); } catch { keys = []; }
        for (const key of keys) {
          let val;
          try { val = obj[key]; } catch { continue; }
          if (!val || typeof val !== 'object' || typeof val.openFile !== 'function') continue;
          if (seen.has(val)) continue;
          seen.add(val);
          const isPanel = (typeof key === 'symbol' && key.description === 'panelApi')
            || (typeof val.openAgent === 'function' && typeof val.openCompaction === 'function')
            || (typeof val.openAgent === 'function' && typeof val.openTurnDiff === 'function');
          if (isPanel) primary.push(val);
          else fallback.push(val);
        }
        obj = Object.getPrototypeOf(obj);
        depth += 1;
      }
    }
    return [...primary, ...fallback];
  }

  let lastOpenError = '';
  function nativeOpenFile(absPath, line) {
    const apis = nativeApi ? [nativeApi, ...findPanelApis()] : findPanelApis();
    const payload = { path: absPath };
    const ln = Number(line);
    if (Number.isFinite(ln) && ln > 0) payload.line = ln;
    for (const api of apis) {
      if (!api || typeof api.openFile !== 'function') continue;
      try {
        api.openFile(payload);
        nativeApi = api;
        lastOpenError = '';
        return true;
      } catch (error) {
        lastOpenError = String((error && error.stack) || error || '');
      }
    }
    return false;
  }

  function reportDiag(stage, detail) {
    try {
      const roots = provideRoots();
      const summary = roots.map((r) => {
        let keys = [];
        try { keys = Reflect.ownKeys(r).map((k) => typeof k === 'symbol' ? 'sym:' + String(k.description || '') : String(k)); } catch { /* ignore */ }
        return keys.slice(0, 80);
      });
      const payload = { stage, detail: String(detail || ''), roots: roots.length, keys: summary };
      if (!token) return;
      fetch(BASE + '/api/client-log', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify(payload),
      }).catch(() => {});
    } catch { /* ignore */ }
  }

  // ------------------------------------------------------ path detection
  function parseRef(raw) {
    let value = String(raw || '').trim();
    if (!value) return { file: '', line: undefined, column: undefined };
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")) || (value.startsWith('<') && value.endsWith('>'))) {
      value = value.slice(1, -1).trim();
    }
    let line; let column;
    let m = /(.*?):(\d+)(?::(\d+))?$/.exec(value);
    if (m && !/^[A-Za-z]$/.test(m[1])) {
      value = m[1];
      line = Number(m[2]) || undefined;
      column = Number(m[3]) || undefined;
    } else {
      m = /(.*?)#L(\d+)(?:-L?\d+)?$/i.exec(value);
      if (m) { value = m[1]; line = Number(m[2]) || undefined; }
    }
    return { file: value.trim(), line, column };
  }

  function looksLikeFileRef(raw) {
    let s = String(raw || '').trim();
    if (!s || s.length > 500 || /[\r\n]/.test(s)) return false;
    if (/^(https?:|mailto:|tel:|data:|javascript:|#)/i.test(s)) return false;
    const parsed = parseRef(s);
    s = parsed.file;
    if (!s) return false;
    if (/^[A-Za-z]:[\\/]/.test(s) || s.startsWith('\\\\') || s.startsWith('~/') || s.startsWith('./') || s.startsWith('../')) return true;
    if (/\.[A-Za-z0-9]{1,10}$/.test(s)) {
      if (!/[\\/]/.test(s) && /^v?\d+(\.\d+)+$/i.test(s)) return false;
      return true;
    }
    if (/[\\/]/.test(s) && !/^[/\\]/.test(s) && !/\s/.test(s) && !s.startsWith('-')) return true;
    if (/^\/[^\s/]+\/[^\s]+$/.test(s) && !/^\/api\//i.test(s)) return true;
    return false;
  }

  function extractFileTarget(target) {
    if (!(target instanceof Element)) return '';
    if (target.closest('#pvpp-pick, #pvpp-toast, .ProseMirror, .files-panel, .file-preview, .ptb, aside, .side, input, textarea, select, [contenteditable="true"]')) return '';
    if (!target.closest('.a-msg, .u-turn, .chat, .chat-main, .turn, .con, main, [data-turn-id]')) return '';

    const fp = target.closest('[data-file-path]');
    if (fp && fp.getAttribute('data-file-kind') !== 'folder' && !fp.hasAttribute('data-file-deleted')) {
      const raw = fp.getAttribute('data-file-path') || '';
      if (raw) return raw;
    }
    const pill = target.closest('.mention-pill');
    if (pill) {
      const kind = pill.getAttribute('data-mention-kind');
      if (kind === 'folder') return '';
      const raw = pill.getAttribute('data-mention-action-path') || pill.getAttribute('data-mention-path') || '';
      if (raw && (kind === 'file' || !kind || looksLikeFileRef(raw))) return raw;
    }
    const a = target.closest('a[href]');
    if (a) {
      const kind = a.getAttribute('data-link-kind');
      if (kind && kind !== 'file') return '';
      const href = a.getAttribute('href') || '';
      if (/^(https?:|mailto:|tel:|data:|javascript:|#)/i.test(href)) return '';
      if (looksLikeFileRef(href)) return href;
      const text = a.textContent || '';
      if (looksLikeFileRef(text)) return text.trim();
      return '';
    }
    const code = target.closest('code');
    if (code && !code.closest('pre')) {
      const raw = (code.textContent || '').trim();
      if (raw && raw.length <= 400 && looksLikeFileRef(raw)) return raw;
    }
    return '';
  }

  // ------------------------------------------------------ feedback UI
  function toast(text, isError, durationMs) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'pvpp-toast';
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = String(text || '');
    toastEl.classList.toggle('error', !!isError);
    toastEl.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    const ms = durationMs === undefined ? (isError ? 5000 : 2600) : durationMs;
    toastTimer = ms > 0 ? setTimeout(() => { if (toastEl) toastEl.classList.remove('show'); }, ms) : null;
  }

  function hideToast() {
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
    if (toastEl) toastEl.classList.remove('show');
  }

  function closePicker() {
    if (pickerEl) { pickerEl.remove(); pickerEl = null; }
  }

  function showPicker(matches, line, x, y) {
    closePicker();
    pickerEl = document.createElement('div');
    pickerEl.id = 'pvpp-pick';
    pickerEl.setAttribute('role', 'menu');
    pickerEl.innerHTML = '<div class="pvpp-pick-head">找到多个同名文件</div>' + matches.map((m) =>
      '<button class="pvpp-pick-item" type="button" data-path="' + esc(m.path) + '">' +
      '<span class="pvpp-pick-name">' + esc(m.name || baseName(m.path)) + '</span>' +
      '<span class="pvpp-pick-path">' + esc(m.displayPath || m.path) + '</span></button>').join('');
    document.body.appendChild(pickerEl);
    const rect = pickerEl.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - rect.width - 8, x || 80));
    const top = Math.max(8, Math.min(window.innerHeight - rect.height - 8, y || 80));
    pickerEl.style.left = left + 'px';
    pickerEl.style.top = top + 'px';
    pickerEl.addEventListener('click', (ev) => {
      const btn = ev.target && ev.target.closest ? ev.target.closest('.pvpp-pick-item') : null;
      if (!btn) return;
      const p = btn.getAttribute('data-path') || '';
      closePicker();
      if (p) openResolved(p, line).catch((error) => toast(String((error && error.message) || error), true));
    });
  }

  async function resolvePath(raw) {
    const ctx = currentContext();
    return await api('/api/resolve', { method: 'POST', body: { path: raw, cwd: ctx.cwd, roots: ctx.roots } });
  }

  const OFFICE_EXT = /\.(docx?|docm|rtf|odt|xlsx?|xlsm|xlsb|ods|pptx?|pptm|ppsx?|odp)$/i;

  async function openResolved(absPath, line) {
    if (OFFICE_EXT.test(String(absPath || ''))) {
      toast('正在转换 Office 文件…', false, 0);
      let conv;
      try {
        conv = await api('/api/office-preview', { method: 'POST', body: { path: absPath } });
      } catch (error) {
        hideToast();
        toast(String((error && error.message) || error), true);
        return;
      }
      hideToast();
      if (!nativeOpenFile(conv.path)) {
        reportDiag('nativeOpenFile', lastOpenError || 'panelApi not found');
        toast('未找到 Kimi Code 原生预览接口，请按 Ctrl+R 重载客户端后重试', true);
      }
      return;
    }
    if (!nativeOpenFile(absPath, line)) {
      reportDiag('nativeOpenFile', lastOpenError || 'panelApi not found');
      toast('未找到 Kimi Code 原生预览接口，请按 Ctrl+R 重载客户端后重试', true);
    }
  }

  async function openInNativePreview(raw, ev) {
    const res = await resolvePath(raw);
    if (res.ambiguous && Array.isArray(res.matches) && res.matches.length) {
      const x = ev && ev.clientX ? ev.clientX : 80;
      const y = ev && ev.clientY ? ev.clientY : 80;
      showPicker(res.matches, res.line, x, y);
      return;
    }
    await openResolved(res.path, res.line);
  }

  function onDocClick(ev) {
    if (ev.button !== 0) return;
    if (ev.target && ev.target.closest && ev.target.closest('#pvpp-pick')) return;
    if (pickerEl) closePicker();
    const sel = window.getSelection ? window.getSelection() : null;
    if (sel && !sel.isCollapsed && String(sel).trim() !== '') return;
    const raw = extractFileTarget(ev.target);
    if (!raw) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
    openInNativePreview(raw, ev).catch((error) => toast(String((error && error.message) || error), true));
  }

  function onDocMouseOver(ev) {
    const code = ev.target && ev.target.closest ? ev.target.closest('code') : null;
    if (!code || code.closest('pre')) return;
    const raw = (code.textContent || '').trim();
    if (looksLikeFileRef(raw)) code.classList.add('pvpp-file-hint');
  }
  function onDocMouseOut(ev) {
    const code = ev.target && ev.target.closest ? ev.target.closest('code') : null;
    if (code) code.classList.remove('pvpp-file-hint');
  }

  function init() {
    document.addEventListener('click', onDocClick, true);
    document.addEventListener('mouseover', onDocMouseOver, true);
    document.addEventListener('mouseout', onDocMouseOut, true);
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closePicker(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
