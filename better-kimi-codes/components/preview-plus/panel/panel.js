(() => {
  if (window.__pvppStarted) return;
  window.__pvppStarted = true;

  const BASE = 'http://127.0.0.1:18933';
  const PVPP_CLOSE_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

  let token = '';
  let toastEl = null;
  let toastTimer = null;
  let pickerEl = null;
  let menuEl = null;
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
    const out = { cwd: '', roots: [], sessionId: '' };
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
          if (typeof ss.activeSessionId === 'string' && ss.activeSessionId.trim()) out.sessionId = ss.activeSessionId.trim();
          else if (active && typeof active.id === 'string') out.sessionId = active.id;
        }
        const ws = stores.get('kimi.workspaces');
        if (ws) {
          const list = Array.isArray(ws.workspaces) ? ws.workspaces : (Array.isArray(ws.items) ? ws.items : []);
          const activeWs = list.find((w) => w && w.id === ws.activeWorkspaceId) || null;
          for (const w of (activeWs ? [activeWs] : list)) {
            if (!w || typeof w !== 'object') continue;
            addRoot(w.root);
            addRoot(w.path);
            addRoot(w.cwd);
            if (Array.isArray(w.additionalDirs)) for (const d of w.additionalDirs) addRoot(d);
            if (Array.isArray(w.additionalRoots)) for (const d of w.additionalRoots) addRoot(d);
          }
        }
      }
    } catch { /* fallback to lastHookCwd in bridge */ }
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

  // 可预览扩展名分组（与 bridge/server.mjs 保持一致）：前 3 组默认开启，其余默认关闭；
  // 具体启用哪些扩展名由设置侧板调整并保存在桥端 extensionOverrides。
  const EXT_GROUPS = [
    { id: 'docs', label: '文档办公', exts: ['docx', 'doc', 'docm', 'rtf', 'odt', 'xlsx', 'xls', 'xlsm', 'xlsb', 'ods', 'csv', 'tsv', 'pptx', 'ppt', 'pptm', 'ppsx', 'pps', 'odp', 'pdf', 'txt', 'md', 'markdown', 'log', 'rst', 'adoc', 'epub', 'mobi', 'azw3'] },
    { id: 'images', label: '图片设计', exts: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'tif', 'tiff', 'avif', 'heic', 'svg', 'psd', 'ai', 'sketch', 'fig', 'xcf'] },
    { id: 'media', label: '音视频', exts: ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'wma', 'mp4', 'mov', 'avi', 'mkv', 'webm', 'wmv', 'flv', 'm4v'] },
    { id: 'code-web', label: '前端代码', defaultOff: true, exts: ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'vue', 'svelte', 'html', 'htm', 'css', 'scss', 'less'] },
    { id: 'code-py', label: 'Python', defaultOff: true, exts: ['py', 'pyw', 'ipynb'] },
    { id: 'code-shell', label: '脚本与 Shell', defaultOff: true, exts: ['ps1', 'psm1', 'bat', 'cmd', 'sh', 'bash', 'zsh', 'sql'] },
    { id: 'code-backend', label: '后端语言', defaultOff: true, exts: ['java', 'kt', 'kts', 'go', 'rs', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'rb', 'php', 'swift', 'lua', 'r', 'dart', 'scala', 'pl'] },
    { id: 'config', label: '配置与数据', defaultOff: true, exts: ['json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env', 'xml', 'properties', 'graphql', 'proto'] },
    { id: 'build', label: '构建与工程', defaultOff: true, exts: ['gradle', 'cmake', 'dockerfile', 'makefile', 'editorconfig', 'gitignore'] },
    { id: 'archive', label: '压缩文件', defaultOff: true, exts: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'tgz', 'iso'] },
    { id: 'binary', label: '可执行与库', defaultOff: true, exts: ['exe', 'msi', 'dll', 'so', 'dylib', 'bin', 'class', 'jar', 'apk', 'dmg'] },
    { id: 'dataset', label: '数据文件', defaultOff: true, exts: ['db', 'sqlite', 'sqlite3', 'mdb', 'parquet', 'avro', 'npy', 'npz', 'pkl', 'h5', 'safetensors'] },
    { id: 'font', label: '字体文件', defaultOff: true, exts: ['ttf', 'otf', 'woff', 'woff2', 'eot'] },
    { id: 'cad3d', label: '3D 与 CAD', defaultOff: true, exts: ['obj', 'fbx', 'stl', 'gltf', 'glb', 'blend', 'dwg', 'dxf', 'step', 'stp'] },
  ];
  const ALL_EXTS = EXT_GROUPS.flatMap((g) => g.exts);
  function defaultExtEnabled(ext) {
    for (const g of EXT_GROUPS) if (g.exts.includes(ext)) return !g.defaultOff;
    return false;
  }
  let enabledExt = null;
  function applyExtSettings(payload) {
    const groups = payload && payload.extensions && Array.isArray(payload.extensions.groups) ? payload.extensions.groups : null;
    if (groups) {
      enabledExt = new Set();
      for (const g of groups) {
        for (const it of (g.items || [])) if (it.enabled) enabledExt.add(String(it.ext).toLowerCase());
      }
      return;
    }
    const disabled = payload && payload.extensions && Array.isArray(payload.extensions.disabled) ? payload.extensions.disabled : null;
    if (!disabled) { enabledExt = new Set(ALL_EXTS.filter((x) => defaultExtEnabled(x))); return; }
    const off = new Set(disabled.map((x) => String(x).toLowerCase().replace(/^\./, '')));
    enabledExt = new Set(ALL_EXTS.filter((x) => !off.has(x)));
  }
  function extEnabled(ext) {
    const e = String(ext || '').toLowerCase();
    if (!e) return false;
    if (enabledExt) return enabledExt.has(e);
    return defaultExtEnabled(e);
  }

  function looksLikeFileRef(raw) {
    let s = String(raw || '').trim();
    if (!s || s.length > 500 || /[\r\n]/.test(s)) return false;
    if (/^(https?:|mailto:|tel:|data:|javascript:|#)/i.test(s)) return false;
    const parsed = parseRef(s);
    s = parsed.file;
    if (!s) return false;
    if (/^\.[A-Za-z0-9]{1,10}(\s*[\/,、|]\s*\.[A-Za-z0-9]{1,10})+$/.test(s)) return false;
    if (/^\.[A-Za-z0-9]{1,10}$/.test(s)) return false;
    if (s.indexOf('/') < 0 && s.indexOf('\\') < 0 && /\s/.test(s)) return false;
    const base = s.split(/[\\/]/).pop() || '';
    const m = /\.([A-Za-z0-9]+)$/.exec(base);
    return !!(m && extEnabled(m[1]));
  }

  function isFilePill(el) {
    if (!el || !el.matches) return false;
    if (el.matches('.md-file-link')) return true;
    if (!el.matches('.mention-pill')) return false;
    if (el.classList.contains('mention-file')) return true;
    if (el.getAttribute('data-mention-kind') === 'file') return true;
    return el.getAttribute('data-link-kind') === 'file';
  }

  function pillRawOf(el) {
    if (el.matches && el.matches('.md-file-link')) {
      return el.getAttribute('data-raw-path') || el.getAttribute('data-file-path') || '';
    }
    return el.getAttribute('data-mention-action-path') || el.getAttribute('data-mention-path') || el.getAttribute('data-link-href') || el.getAttribute('href') || '';
  }

  function replaceFilePill(el) {
    if (!el || !el.isConnected) return;
    const nameEl = el.querySelector('.mention-pill-name');
    const text = ((nameEl && nameEl.textContent) || el.textContent || el.getAttribute('data-mention-name') || '').trim();
    const raw = pillRawOf(el);
    if (!text) { el.classList.add('pvpp-file-ref-off'); return; }
    const on = !!(raw && looksLikeFileRef(raw));
    const nested = !!(el.parentElement && el.parentElement.closest('code.pvpp-file-ref, a.pvpp-file-ref'));
    const node = document.createElement('a');
    node.textContent = text;
    if (raw) node.setAttribute('data-pvpp-raw', raw);
    if (on && nested) {
      node.className = 'pvpp-file-ref-inner';
    } else if (on) {
      node.className = 'pvpp-file-ref';
    } else {
      node.className = 'pvpp-file-plain';
    }
    el.replaceWith(node);
  }

  const TARGET_SCOPE = '.a-msg, .u-turn, .chat, .chat-main, .turn, .con, main, [data-turn-id]';
  const TARGET_EXCLUDE = '#pvpp-pick, #pvpp-menu, #pvpp-toast, .ProseMirror, .files-panel, .file-preview, .ptb, aside, .side, input, textarea, select, [contenteditable="true"]';

  function extractFileTarget(target) {
    if (!(target instanceof Element)) return '';
    if (target.closest(TARGET_EXCLUDE)) return '';
    if (!target.closest(TARGET_SCOPE)) return '';

    const ref = target.closest('.pvpp-file-ref[data-pvpp-raw]');
    if (ref) {
      const raw = ref.getAttribute('data-pvpp-raw') || '';
      if (raw && looksLikeFileRef(raw)) return raw;
    }
    const fp = target.closest('[data-file-path]');
    if (fp && fp.getAttribute('data-file-kind') !== 'folder' && !fp.hasAttribute('data-file-deleted')) {
      const raw = fp.getAttribute('data-file-path') || '';
      if (raw) return raw;
    }
    const link = target.closest('.md-file-link');
    if (link) {
      const raw = pillRawOf(link);
      return raw && looksLikeFileRef(raw) ? raw : '';
    }
    const pill = target.closest('.mention-pill');
    if (pill) {
      if (pill.classList.contains('pvpp-file-ref-off')) return '';
      const kind = pill.getAttribute('data-mention-kind');
      if (kind && kind !== 'file') return '';
      const linkKind = pill.getAttribute('data-link-kind');
      if (linkKind && linkKind !== 'file') return '';
      const raw = pillRawOf(pill);
      if (raw && looksLikeFileRef(raw)) return raw;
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
      const raw = (code.getAttribute('data-pvpp-raw') || code.textContent || '').trim();
      if (raw && raw.length <= 400 && looksLikeFileRef(raw)) return raw;
    }
    return '';
  }

  // ------------------------------------------------------ highlighter marks
  // Mark file references inside chat messages with a persistent highlighter
  // stroke; re-scan incrementally as streaming content / virtualized turns render.
  const REF_SCOPE = '.a-msg, .u-turn';
  const REF_EXCLUDE = '#pvpp-pick, #pvpp-menu, #pvpp-toast, .ProseMirror, .files-panel, .file-preview, .ptb, aside, .side, input, textarea, select, [contenteditable="true"]';

  function fileRefRaw(el) {
    if (el.matches('.md-file-link')) {
      const raw = pillRawOf(el);
      return raw && looksLikeFileRef(raw) ? raw : '';
    }
    if (el.matches('.mention-pill')) {
      const kind = el.getAttribute('data-mention-kind');
      if (kind && kind !== 'file') return '';
      const linkKind = el.getAttribute('data-link-kind');
      if (linkKind && linkKind !== 'file') return '';
      const raw = pillRawOf(el);
      return raw && looksLikeFileRef(raw) ? raw : '';
    }
    if (el.matches('code')) {
      if (el.closest('pre')) return '';
      const raw = (el.getAttribute('data-pvpp-raw') || el.textContent || '').trim();
      return raw && raw.length <= 400 && looksLikeFileRef(raw) ? raw : '';
    }
    if (el.matches('a[href]')) {
      const kind = el.getAttribute('data-link-kind');
      if (kind && kind !== 'file') return '';
      const href = el.getAttribute('href') || '';
      if (/^(https?:|mailto:|tel:|data:|javascript:|#)/i.test(href)) return '';
      if (looksLikeFileRef(href)) return href;
      const text = (el.textContent || '').trim();
      return text && looksLikeFileRef(text) ? text : '';
    }
    return '';
  }

  function markRefElement(el) {
    if (isFilePill(el)) { replaceFilePill(el); return; }
    if (el.matches('a.pvpp-file-ref, a.pvpp-file-plain, a.pvpp-file-ref-inner')) {
      const raw = el.getAttribute('data-pvpp-raw') || '';
      const on = !!(raw && looksLikeFileRef(raw));
      const nested = el.matches('.pvpp-file-ref-inner')
        || !!(el.parentElement && el.parentElement.closest('code.pvpp-file-ref, a.pvpp-file-ref'));
      const want = on && nested ? 'pvpp-file-ref-inner' : (on ? 'pvpp-file-ref' : 'pvpp-file-plain');
      if (el.className !== want) el.className = want;
      return;
    }
    const isPill = el.matches('.mention-pill');
    if (fileRefRaw(el)) {
      if (isPill) {
        el.classList.add('pvpp-file-ref-pill');
        el.classList.remove('pvpp-file-ref', 'pvpp-file-ref-off');
      } else {
        el.classList.add('pvpp-file-ref');
        el.classList.remove('pvpp-file-ref-pill', 'pvpp-file-ref-off');
      }
    } else if (!isPill && localFileHref(el)) {
      // 带 file:// 的本地文件链接客户端不会转成文件胶囊；扩展名未启用时
      // 还原为普通文字，避免留下原生蓝色链接与原生预览入口。
      const node = document.createElement('a');
      node.className = 'pvpp-file-plain';
      node.textContent = (el.textContent || '').trim();
      el.replaceWith(node);
    } else {
      el.classList.remove('pvpp-file-ref', 'pvpp-file-ref-pill');
      el.classList.toggle('pvpp-file-ref-off', isPill && isFilePill(el));
    }
  }

  function localFileHref(el) {
    if (!el || !el.matches || !el.matches('a[href]')) return '';
    const kind = el.getAttribute('data-link-kind');
    if (kind && kind !== 'file') return '';
    const href = el.getAttribute('href') || '';
    if (!/^file:\/\//i.test(href)) return '';
    if (/[\\/]$/.test(href.replace(/[?#].*$/, ''))) return '';
    return href;
  }

  const REF_SELECTOR = 'code, a[href], .mention-pill, .md-file-link, .pvpp-file-ref[data-pvpp-raw], .pvpp-file-plain[data-pvpp-raw], .pvpp-file-ref-inner';

  function markFileRefs(root) {
    const scope = root && root.nodeType === 1 ? root : document;
    if (scope.matches && scope.matches(REF_SELECTOR)) {
      if (scope.closest(REF_SCOPE) && !scope.closest(REF_EXCLUDE)) markRefElement(scope);
    }
    let nodes;
    try { nodes = scope.querySelectorAll(REF_SELECTOR); } catch { return; }
    for (const el of nodes) {
      if (!el.closest(REF_SCOPE) || el.closest(REF_EXCLUDE)) continue;
      markRefElement(el);
    }
  }

  let markTimer = null;
  const pendingMark = new Set();
  function scheduleMark(nodes) {
    for (const n of nodes) {
      if (!n || n.nodeType !== 1) continue;
      pendingMark.add(n);
      const host = n.closest ? n.closest(REF_SELECTOR) : null;
      if (host) pendingMark.add(host);
    }
    if (markTimer) return;
    markTimer = setTimeout(() => {
      markTimer = null;
      const list = [...pendingMark];
      pendingMark.clear();
      for (const n of list) {
        if (n.isConnected) markFileRefs(n);
      }
    }, 120);
  }

  function startObserver() {
    markFileRefs(document);
    try {
      const mo = new MutationObserver((records) => {
        const immediate = [];
        const delayed = [];
        for (const r of records) {
          if (r.type === 'childList') {
            for (const n of r.addedNodes) {
              if (n.nodeType !== 1) continue;
              if (n.closest && n.closest(REF_SCOPE)) {
                immediate.push(n);
                // 客户端会把已渲染的本地链接原地改写成 .mention-pill.mention-file
                // （只改 class 并替换子节点，不新增链接节点）；把所在宿主一起重扫，
                // 否则先被标成 a[href] 的链接会丢掉高亮样式。
                const host = n.closest(REF_SELECTOR);
                if (host && host !== n) immediate.push(host);
              } else if (n.matches && (n.matches(REF_SELECTOR) || n.querySelector('.a-msg, .u-turn, ' + REF_SELECTOR))) immediate.push(n);
            }
          } else if (r.type === 'characterData') {
            const el = r.target && r.target.parentElement;
            if (el && el.closest && el.closest(REF_SCOPE)) delayed.push(el);
          }
        }
        // Newly inserted nodes (session switch, new messages) are replaced
        // synchronously in the microtask checkpoint, before the browser paints
        // the client's native blue file link. Streaming text updates stay
        // debounced so token-by-token characterData does not trigger rescans.
        if (immediate.length) {
          for (const n of immediate) {
            if (n.isConnected) markFileRefs(n);
          }
        }
        if (delayed.length) scheduleMark(delayed);
      });
      // Only watch node/character mutations inside chat messages. Observing
      // class attributes on the whole page used to receive hundreds of
      // same-value class writes per second from the client renderer.
      mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    } catch { /* ignore */ }
  }

  // ------------------------------------------------------ settings
  let settingsCache = null;
  let settingsPromise = null;
  async function loadSettings() {
    if (settingsCache) return settingsCache;
    if (!settingsPromise) {
      settingsPromise = api('/api/settings')
        .then((data) => {
          settingsCache = data;
          applyExtSettings(data);
          markFileRefs(document);
          return data;
        })
        .catch(() => ({ engines: { office: false, libreoffice: false } }))
        .finally(() => { settingsPromise = null; });
    }
    return settingsPromise;
  }

  // ------------------------------------------------------ settings panel (right dock)
  let settingsOpen = false;
  let settingsHost = null;
  let settingsData = null;
  let settingsNote = '';
  let settingsNoteTimer = null;
  let settingsSaveTimer = null;
  let settingsSeq = 0;
  let settingsQuery = '';
  const groupOpen = {};

  function settingsNoteSet(text) {
    settingsNote = text || '';
    if (settingsNoteTimer) clearTimeout(settingsNoteTimer);
    settingsNoteTimer = text ? setTimeout(() => {
      settingsNote = '';
      settingsNoteTimer = null;
      renderSettingsFootOnly();
    }, 2600) : null;
  }

  function ensureSettingsHost() {
    if (settingsHost && settingsHost.isConnected) return settingsHost;
    settingsHost = document.getElementById('pvpp-settings-host');
    if (!settingsHost) {
      settingsHost = document.createElement('div');
      settingsHost.id = 'pvpp-settings-host';
      settingsHost.classList.add('bkc-skin');
      settingsHost.addEventListener('click', onSettingsClick);
      settingsHost.addEventListener('change', onSettingsChange);
      settingsHost.addEventListener('input', onSettingsInput);
      document.body.appendChild(settingsHost);
    }
    return settingsHost;
  }

  function syncSettingsTop() {
    const host = settingsHost || document.getElementById('pvpp-settings-host');
    if (!host) return;
    const bar = document.querySelector('header.custom-titlebar');
    if (bar) {
      const rect = bar.getBoundingClientRect();
      if (rect.height > 0) { host.style.top = Math.max(0, Math.round(rect.bottom)) + 'px'; return; }
    }
    host.style.top = '';
  }

  const CHEV_RIGHT = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5"/></svg>';
  const CHEV_DOWN = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 6 8 10.5 12.5 6"/></svg>';
  const SEARCH_ICON = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/></svg>';

  function visibleGroupItems(g) {
    const rawQ = settingsQuery.trim().toLowerCase();
    const q = rawQ.replace(/^\./, '');
    const items = Array.isArray(g.items) ? g.items : [];
    if (!q) return items;
    if (String(g.label || '').toLowerCase().includes(rawQ)) return items;
    return items.filter((it) => it.ext.toLowerCase().includes(q));
  }

  function settingsGroupsHtml() {
    const data = settingsData;
    if (!data || !data.extensions || !Array.isArray(data.extensions.groups)) {
      return '<div class="pvpp-set-empty">正在加载…</div>';
    }
    const searching = !!settingsQuery.trim();
    const parts = [];
    for (const g of data.extensions.groups) {
      const allItems = Array.isArray(g.items) ? g.items : [];
      const vis = visibleGroupItems(g);
      if (!vis.length) continue;
      const onTotal = allItems.filter((it) => it.enabled).length;
      const expanded = searching ? true : !!groupOpen[g.id];
      const body = expanded
        ? '<div class="pvpp-set-group-body">' +
            '<div class="pvpp-set-group-tools">' +
              '<button class="pvpp-set-link" type="button" data-act="group-all" data-group="' + esc(g.id) + '">全选</button>' +
              '<button class="pvpp-set-link" type="button" data-act="group-none" data-group="' + esc(g.id) + '">全不选</button>' +
            '</div>' +
            '<div class="pvpp-set-grid">' + vis.map((it) =>
              '<label class="pvpp-set-item' + (it.enabled ? ' on' : '') + '">' +
                '<input type="checkbox" data-ext="' + esc(it.ext) + '"' + (it.enabled ? ' checked' : '') + '>' +
                '<span class="pvpp-set-ext">.' + esc(it.ext) + '</span>' +
              '</label>').join('') + '</div>' +
          '</div>'
        : '';
      parts.push(
        '<div class="pvpp-set-group' + (expanded ? ' expanded' : '') + '" data-group="' + esc(g.id) + '">' +
          '<div class="pvpp-set-group-head">' +
            '<button class="pvpp-set-group-toggle" type="button" data-act="group-toggle" data-group="' + esc(g.id) + '" aria-expanded="' + (expanded ? 'true' : 'false') + '">' +
              '<span class="pvpp-set-chev">' + (expanded ? CHEV_DOWN : CHEV_RIGHT) + '</span>' +
              '<span class="pvpp-set-group-title">' + esc(g.label || g.id) + '</span>' +
              '<span class="pvpp-set-group-count">' + onTotal + ' / ' + allItems.length + '</span>' +
            '</button>' +
          '</div>' +
          body +
        '</div>');
    }
    return parts.length ? parts.join('') : '<div class="pvpp-set-empty">无匹配的扩展名</div>';
  }

  function settingsFootNote() {
    if (settingsNote) return settingsNote;
    const groups = (settingsData && settingsData.extensions && Array.isArray(settingsData.extensions.groups))
      ? settingsData.extensions.groups : [];
    const totalOn = groups.reduce((n, g) => n + (g.items || []).filter((it) => it.enabled).length, 0);
    return groups.length ? '已启用 ' + totalOn + ' 个扩展名' : '';
  }

  function renderSettingsFootOnly() {
    const note = settingsHost && settingsHost.querySelector('.pvpp-set-note');
    if (note) note.textContent = settingsFootNote();
  }

  function refreshSettingsGroups() {
    const host = settingsHost;
    if (!host || !settingsOpen) return;
    const box = host.querySelector('.pvpp-set-groups');
    if (!box) { renderSettingsPanel(); return; }
    const keepScroll = host.scrollTop;
    box.innerHTML = settingsGroupsHtml();
    renderSettingsFootOnly();
    host.scrollTop = keepScroll;
    const clearBtn = host.querySelector('[data-act="clear-search"]');
    if (clearBtn) clearBtn.style.visibility = settingsQuery ? 'visible' : 'hidden';
  }

  function renderSettingsPanel() {
    const host = ensureSettingsHost();
    const collapsed = !settingsOpen;
    const keepScroll = host.scrollTop;
    host.classList.toggle('pvpp-collapsed', collapsed);
    host.setAttribute('aria-hidden', collapsed ? 'true' : 'false');
    syncSettingsTop();
    if (collapsed) return;
    const active = document.activeElement;
    const hadFocus = !!(active && host.contains(active) && active.id === 'pvpp-set-search-input');
    host.innerHTML =
      '<div class="pvpp-set-head">' +
        '<span class="pvpp-set-title">增强预览</span>' +
        '<span class="pvpp-set-grow"></span>' +
        '<button class="pvpp-set-icon" type="button" data-act="close" title="收起面板" aria-label="收起面板">' + PVPP_CLOSE_ICON + '</button>' +
      '</div>' +
      '<div class="pvpp-set-search">' +
        '<span class="pvpp-set-search-ic">' + SEARCH_ICON + '</span>' +
        '<input id="pvpp-set-search-input" type="text" placeholder="搜索扩展名，如 pdf、js" autocomplete="off" spellcheck="false" value="' + esc(settingsQuery) + '">' +
        '<button class="pvpp-set-search-clear" type="button" data-act="clear-search" title="清空搜索" style="visibility:' + (settingsQuery ? 'visible' : 'hidden') + '">×</button>' +
      '</div>' +
      '<div class="pvpp-set-groups">' + settingsGroupsHtml() + '</div>' +
      '<div class="pvpp-set-foot">' +
        '<span class="pvpp-set-note">' + esc(settingsFootNote()) + '</span>' +
        '<button class="pvpp-set-btn" type="button" data-act="reset">恢复默认</button>' +
      '</div>';
    host.scrollTop = keepScroll;
    if (hadFocus) {
      const inp = host.querySelector('#pvpp-set-search-input');
      if (inp) { inp.focus(); try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch {} }
    }
  }

  async function loadSettingsPanel(force) {
    try {
      const data = await api('/api/settings');
      settingsCache = data;
      settingsData = data;
      applyExtSettings(data);
      markFileRefs(document);
    } catch { /* keep previous */ }
    if (force) renderSettingsPanel();
  }

  function scheduleSaveExtensions() {
    if (settingsSaveTimer) clearTimeout(settingsSaveTimer);
    settingsSaveTimer = setTimeout(() => {
      settingsSaveTimer = null;
      saveExtensions();
    }, 180);
  }

  async function saveExtensions() {
    if (!settingsData || !settingsData.extensions || !Array.isArray(settingsData.extensions.groups)) return;
    const overrides = {};
    for (const g of settingsData.extensions.groups) {
      for (const it of (g.items || [])) overrides[it.ext] = !!it.enabled;
    }
    const seq = ++settingsSeq;
    try {
      const payload = await api('/api/settings/extensions', { method: 'POST', body: { overrides } });
      if (seq !== settingsSeq) return;
      settingsData = payload;
      settingsCache = payload;
      applyExtSettings(payload);
      markFileRefs(document);
      settingsNoteSet('已保存，修改立即生效');
    } catch (error) {
      if (seq !== settingsSeq) return;
      settingsNoteSet('保存失败：' + String((error && error.message) || error));
    }
    refreshSettingsGroups();
  }

  async function resetExtensionsDefault() {
    const seq = ++settingsSeq;
    try {
      const payload = await api('/api/settings/extensions', { method: 'POST', body: { overrides: {} } });
      if (seq !== settingsSeq) return;
      settingsData = payload;
      settingsCache = payload;
      applyExtSettings(payload);
      markFileRefs(document);
      settingsNoteSet('已恢复默认设置');
    } catch (error) {
      if (seq !== settingsSeq) return;
      settingsNoteSet('重置失败：' + String((error && error.message) || error));
    }
    refreshSettingsGroups();
  }

  function onSettingsClick(ev) {
    const t = ev.target && ev.target.closest ? ev.target.closest('[data-act]') : null;
    if (!t) return;
    const act = t.getAttribute('data-act');
    if (act === 'close') { ev.preventDefault(); closeSettingsPanel(); return; }
    if (act === 'clear-search') {
      ev.preventDefault();
      settingsQuery = '';
      const inp = settingsHost && settingsHost.querySelector('#pvpp-set-search-input');
      if (inp) inp.value = '';
      refreshSettingsGroups();
      return;
    }
    if (!settingsData || !settingsData.extensions) return;
    if (act === 'group-toggle') {
      ev.preventDefault();
      const gid = t.getAttribute('data-group');
      groupOpen[gid] = !groupOpen[gid];
      refreshSettingsGroups();
      return;
    }
    if (act === 'reset') {
      ev.preventDefault();
      resetExtensionsDefault();
      return;
    }
    if (act === 'group-all' || act === 'group-none') {
      ev.preventDefault();
      const gid = t.getAttribute('data-group');
      const g = settingsData.extensions.groups.find((x) => x.id === gid);
      if (!g) return;
      const on = act === 'group-all';
      for (const it of visibleGroupItems(g)) it.enabled = on;
      refreshSettingsGroups();
      scheduleSaveExtensions();
    }
  }

  function onSettingsInput(ev) {
    const t = ev.target;
    if (!t || t.id !== 'pvpp-set-search-input') return;
    settingsQuery = t.value || '';
    refreshSettingsGroups();
  }

  function onSettingsChange(ev) {
    const t = ev.target;
    if (!t || t.type !== 'checkbox' || !t.hasAttribute('data-ext')) return;
    const ext = t.getAttribute('data-ext');
    if (!settingsData || !settingsData.extensions) return;
    for (const g of settingsData.extensions.groups) {
      const it = (g.items || []).find((x) => x.ext === ext);
      if (it) { it.enabled = t.checked; break; }
    }
    const label = t.closest ? t.closest('.pvpp-set-item') : null;
    if (label) label.classList.toggle('on', t.checked);
    const gid = label && label.closest ? label.closest('.pvpp-set-group') : null;
    const g = gid && settingsData.extensions.groups.find((x) => x.id === gid.getAttribute('data-group'));
    if (g) {
      const allItems = g.items || [];
      const cnt = gid.querySelector('.pvpp-set-group-count');
      if (cnt) cnt.textContent = allItems.filter((x) => x.enabled).length + ' / ' + allItems.length;
    }
    renderSettingsFootOnly();
    scheduleSaveExtensions();
  }

  function openSettingsPanel() {
    settingsOpen = true;
    document.documentElement.classList.add('pvpp-dock-open');
    ensureSettingsHost();
    renderSettingsPanel();
    loadSettingsPanel(true);
    document.dispatchEvent(new CustomEvent('bkc:dock-open', { detail: 'pvpp' }));
    document.dispatchEvent(new CustomEvent('bkc:dock-toggle', { detail: 'pvpp' }));
  }

  function closeSettingsPanel() {
    if (!settingsOpen) return;
    settingsOpen = false;
    document.documentElement.classList.remove('pvpp-dock-open');
    renderSettingsPanel();
    document.dispatchEvent(new CustomEvent('bkc:dock-toggle', { detail: 'pvpp' }));
  }

  window.__pvppSettings = {
    isOpen() { return settingsOpen; },
    open() { openSettingsPanel(); },
    close() { closeSettingsPanel(); },
    toggle() { if (settingsOpen) closeSettingsPanel(); else openSettingsPanel(); },
  };

  document.addEventListener('bkc:dock-open', (e) => {
    if (e.detail && e.detail !== 'pvpp' && settingsOpen) closeSettingsPanel();
  });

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
  function closeMenu() {
    if (menuEl) { menuEl.remove(); menuEl = null; }
  }

  function positionPopup(el, x, y) {
    const rect = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - rect.width - 8, x || 80));
    const top = Math.max(8, Math.min(window.innerHeight - rect.height - 8, y || 80));
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }

  let menuSeq = 0;
  function showMenu(items, x, y) {
    closePicker();
    closeMenu();
    const list = (items || []).filter(Boolean);
    if (!list.length) return 0;
    menuSeq += 1;
    const seq = menuSeq;
    menuEl = document.createElement('div');
    menuEl.id = 'pvpp-menu';
    menuEl.setAttribute('role', 'menu');
    menuEl.dataset.menuSeq = String(seq);
    menuEl.innerHTML = list.map((it, i) => {
      if (it.divider) return '<div class="pvpp-menu-sep"></div>';
      if (it.heading) return '<div class="pvpp-menu-head">' + esc(it.heading) + '</div>';
      return '<button class="pvpp-menu-item' + (it.primary ? ' primary' : '') + (it.disabled ? ' disabled' : '') + '" type="button" role="menuitem" data-idx="' + i + '"' + (it.disabled ? ' disabled' : '') + '>' +
        '<span class="pvpp-menu-label">' + esc(it.label) + '</span>' +
        (it.hint ? '<span class="pvpp-menu-hint">' + esc(it.hint) + '</span>' : '') +
        '</button>';
    }).join('');
    document.body.appendChild(menuEl);
    positionPopup(menuEl, x, y);
    menuEl.addEventListener('click', (ev) => {
      const btn = ev.target && ev.target.closest ? ev.target.closest('.pvpp-menu-item') : null;
      if (!btn || btn.disabled) return;
      const item = list[Number(btn.getAttribute('data-idx'))];
      closeMenu();
      if (item && typeof item.onClick === 'function') item.onClick();
    });
    menuEl.addEventListener('contextmenu', (ev) => ev.preventDefault());
    return seq;
  }

  function showPicker(matches, line, x, y) {
    closePicker();
    closeMenu();
    pickerEl = document.createElement('div');
    pickerEl.id = 'pvpp-pick';
    pickerEl.setAttribute('role', 'menu');
    pickerEl.innerHTML = '<div class="pvpp-pick-head">找到多个同名文件</div>' + matches.map((m) =>
      '<button class="pvpp-pick-item" type="button" data-path="' + esc(m.path) + '">' +
      '<span class="pvpp-pick-name">' + esc(m.name || baseName(m.path)) + '</span>' +
      '<span class="pvpp-pick-path">' + esc(m.displayPath || m.path) + '</span></button>').join('');
    document.body.appendChild(pickerEl);
    positionPopup(pickerEl, x, y);
    pickerEl.addEventListener('click', (ev) => {
      const btn = ev.target && ev.target.closest ? ev.target.closest('.pvpp-pick-item') : null;
      if (!btn) return;
      const p = btn.getAttribute('data-path') || '';
      closePicker();
      if (p) openResolved(p, line).catch((error) => toast(String((error && error.message) || error), true));
    });
  }

  // ------------------------------------------------------ opening flows
  async function resolvePath(raw) {
    const ctx = currentContext();
    return await api('/api/resolve', { method: 'POST', body: { path: raw, cwd: ctx.cwd, roots: ctx.roots, sessionId: ctx.sessionId } });
  }

  const OFFICE_EXT = /\.(docx?|docm|rtf|odt|xlsx?|xlsm|xlsb|ods|pptx?|pptm|ppsx?|odp)$/i;

  async function convertAndPreview(absPath) {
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
  }

  async function openExternal(absPath) {
    try {
      await api('/api/open-external', { method: 'POST', body: { path: absPath } });
    } catch (error) {
      toast(String((error && error.message) || error), true);
    }
  }

  async function revealExternal(absPath) {
    try {
      await api('/api/reveal', { method: 'POST', body: { path: absPath } });
    } catch (error) {
      toast(String((error && error.message) || error), true);
    }
  }

  function openNative(absPath, line) {
    if (!nativeOpenFile(absPath, line)) {
      reportDiag('nativeOpenFile', lastOpenError || 'panelApi not found');
      toast('未找到 Kimi Code 原生预览接口，请按 Ctrl+R 重载客户端后重试', true);
    }
  }

  // Implicit open policy: local Office handles Office files when installed;
  // otherwise Office files are converted to PDF and shown in native preview;
  // every other file opens in Kimi Code native preview.
  async function openResolved(absPath, line) {
    if (OFFICE_EXT.test(String(absPath || ''))) {
      const cfg = await loadSettings();
      const hasOffice = !!(cfg && cfg.engines && cfg.engines.office);
      if (hasOffice) {
        await openExternal(absPath);
        return;
      }
      await convertAndPreview(absPath);
      return;
    }
    openNative(absPath, line);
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

  function copyText(text) {
    const done = () => toast('已复制路径');
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
        return;
      }
    } catch { /* fall through */ }
    fallbackCopy(text, done);
  }
  function fallbackCopy(text, done) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      done();
    } catch { toast('复制失败', true); }
  }

  const resolveCache = new Map();
  function cachedResolve(raw) {
    const ctx = currentContext();
    const key = raw + '|' + (ctx.sessionId || '');
    const hit = resolveCache.get(key);
    if (hit && Date.now() - hit.at < 15000) return Promise.resolve(hit.res);
    const p = resolvePath(raw).then((res) => {
      resolveCache.set(key, { at: Date.now(), res });
      return res;
    });
    p.catch(() => {});
    return p;
  }

  const assocCache = new Map();
  function loadAssociations(absPath) {
    const m = /\.([A-Za-z0-9]+)$/.exec(String(absPath || ''));
    const key = m ? m[1].toLowerCase() : (':' + absPath);
    const hit = assocCache.get(key);
    if (hit && Date.now() - hit.at < 60000) return Promise.resolve(hit.res);
    const p = api('/api/associations', { method: 'POST', body: { path: absPath } }).then((res) => {
      assocCache.set(key, { at: Date.now(), res });
      return res;
    });
    p.catch(() => {});
    return p;
  }

  function openWith(absPath, id) {
    toast(id === 'system-dialog' ? '正在打开“打开方式”…' : '正在用所选程序打开…', false, 1200);
    api('/api/open-with', { method: 'POST', body: { path: absPath, id } })
      .then(() => hideToast())
      .catch((error) => toast(String((error && error.message) || error), true));
  }

  function buildOpenWithItems(baseItems, targetPath, assoc) {
    const items = baseItems.filter((it) => !it.divider && it.label !== '复制路径');
    const copyItem = baseItems.find((it) => it.label === '复制路径');
    const handlers = Array.isArray(assoc.handlers) ? assoc.handlers : [];
    items.push({ divider: true });
    items.push({ heading: '打开方式' + (assoc.ext ? ' · ' + assoc.ext : '') });
    for (const h of handlers.slice(0, 8)) {
      items.push({
        label: h.name,
        hint: h.isDefault ? '默认' : '',
        onClick: () => openWith(targetPath, h.id),
      });
    }
    if (!handlers.length) {
      items.push({ label: '未检测到已注册的打开方式', disabled: true });
    }
    items.push({ label: '选择其他应用…', onClick: () => openWith(targetPath, 'system-dialog') });
    items.push({ divider: true });
    if (copyItem) items.push(copyItem);
    return items;
  }

  function buildContextMenu(raw, pending, x, y) {
    const parsed = parseRef(raw);
    const lineHint = parsed.line ? ('第 ' + parsed.line + ' 行') : '';
    const run = (action) => {
      pending.then((res) => {
        if (res.ambiguous && Array.isArray(res.matches) && res.matches.length) {
          if (res.matches.length === 1) {
            action(res.matches[0].path, res.matches[0].line || res.line);
            return;
          }
          showMenu(res.matches.slice(0, 8).map((m) => ({
            label: m.name || baseName(m.path),
            hint: m.displayPath || m.path,
            onClick: () => action(m.path, m.line || res.line),
          })), x, y);
          return;
        }
        action(res.path, res.line);
      }).catch((error) => toast(String((error && error.message) || error), true));
    };
    const items = [
      { label: '打开', hint: lineHint, primary: true, onClick: () => run((p, ln) => openResolved(p, ln).catch((error) => toast(String((error && error.message) || error), true))) },
      { label: '显示文件位置', onClick: () => run((p) => revealExternal(p)) },
      { divider: true },
      { label: '复制路径', onClick: () => run((p) => copyText(p)) },
    ];
    const seq = showMenu(items, x, y);

    pending.then((res) => {
      if (!res) return;
      if (res.ambiguous && Array.isArray(res.matches) && res.matches.length && res.matches.length !== 1) return;
      const targetPath = (res.ambiguous && Array.isArray(res.matches) && res.matches.length === 1)
        ? res.matches[0].path
        : res.path;
      if (!targetPath) return;
      loadAssociations(targetPath).then((assoc) => {
        if (!menuEl || menuEl.dataset.menuSeq !== String(seq)) return;
        if (!assoc || !assoc.ok || assoc.platform !== 'win32') return;
        showMenu(buildOpenWithItems(items, targetPath, assoc), x, y);
      }).catch(() => {});
    }).catch(() => {});
  }

  function onDocContextMenu(ev) {
    if (ev.target && ev.target.closest && ev.target.closest('#pvpp-pick, #pvpp-menu, #pvpp-toast')) return;
    const raw = extractFileTarget(ev.target);
    if (!raw) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
    closePicker();
    closeMenu();
    const x = ev.clientX || 80;
    const y = ev.clientY || 80;
    buildContextMenu(raw, cachedResolve(raw), x, y);
  }

  function onDocClick(ev) {
    if (ev.button !== 0) return;
    if (ev.target && ev.target.closest && ev.target.closest('#pvpp-pick, #pvpp-menu')) return;
    closeMenu();
    if (pickerEl) closePicker();
    const offPill = ev.target && ev.target.closest ? ev.target.closest('.mention-pill.pvpp-file-ref-off') : null;
    if (offPill) {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      return;
    }
    const sel = window.getSelection ? window.getSelection() : null;
    if (sel && !sel.isCollapsed && String(sel).trim() !== '') return;
    const raw = extractFileTarget(ev.target);
    if (!raw) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
    openInNativePreview(raw, ev).catch((error) => toast(String((error && error.message) || error), true));
  }

  function init() {
    document.addEventListener('click', onDocClick, true);
    document.addEventListener('contextmenu', onDocContextMenu, true);
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') { closePicker(); closeMenu(); }
      if ((ev.key === 'Enter' || ev.key === ' ') && ev.target && ev.target.closest && ev.target.closest('.mention-pill.pvpp-file-ref-off')) {
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      }
    }, true);
    startObserver();
    loadSettings();
    ensureSettingsHost();
    renderSettingsPanel();
    window.addEventListener('resize', () => { syncSettingsTop(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
