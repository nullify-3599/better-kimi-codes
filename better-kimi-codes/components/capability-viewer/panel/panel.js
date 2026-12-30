(() => {
  if (window.__capvPanelStarted) return;
  window.__capvPanelStarted = true;

  const API = 'http://127.0.0.1:18934';
  let open = false;
  let data = null;
  let loading = false;
  let error = '';
  let tab = 'skills';
  let scope = 'all';
  let query = '';
  let expanded = new Set();
  let detail = null;
  let detailContent = '';
  let detailError = '';
  let detailLoading = false;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);

  const HEADER_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/><path d="M3 17l9 5 9-5" opacity="0.45"/></svg>';
  const CLOSE_ICON = "<svg viewBox=\"0 0 24 24\" width=\"14\" height=\"14\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M18 6 6 18M6 6l12 12\"/></svg>";
  const CHEV_ICON = "<svg viewBox=\"0 0 24 24\" width=\"13\" height=\"13\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"m9 18 6-6-6-6\"/></svg>";
  const REFRESH_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M20 11a8 8 0 10-2.3 6.3"/><path d="M20 5v6h-6"/></svg>';
  const SEARCH_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">' +
    '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>';
  const BACK_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M14.5 5.5L8 12l6.5 6.5"/></svg>';

  const SCOPE_LABEL = { user: '用户', project: '项目', global: '全局' };
  const SCOPE_DEFS = [
    ['all', '全部'],
    ['user', '用户'],
    ['project', '项目'],
    ['global', '全局'],
  ];

  function currentSessionId() {
    try {
      const el = document.querySelector('.s-item.cur[data-session-id]');
      const sid = el && el.getAttribute('data-session-id');
      if (sid && /^[A-Za-z0-9_-]+$/.test(sid)) return sid;
    } catch { /* ignore */ }
    try {
      const m = String(location.pathname || '').match(/\/sessions\/([^/?#]+)/);
      if (m) {
        const sid = decodeURIComponent(m[1]);
        if (/^[A-Za-z0-9_-]+$/.test(sid)) return sid;
      }
    } catch { /* ignore */ }
    return '';
  }

  function shortCwd(value) {
    const parts = String(value || '').split(/[\\/]+/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : '';
  }

  function badge(scope) {
    const key = SCOPE_LABEL[scope] ? scope : 'user';
    return '<span class="capv-badge scope ' + key + '">' + SCOPE_LABEL[key] + '</span>';
  }

  async function fetchCapabilities() {
    if (loading) return;
    loading = true;
    error = '';
    if (open) renderPopover();
    const sid = currentSessionId();
    try {
      const res = await fetch(API + '/api/capabilities?session=' + encodeURIComponent(sid), { cache: 'no-store' });
      const body = await res.json();
      if (!res.ok || !body || body.ok === false) throw new Error((body && body.error) || ('HTTP ' + res.status));
      data = body;
    } catch (e) {
      error = String((e && e.message) || e);
    } finally {
      loading = false;
    }
    if (open) renderPopover();
  }

  // ------------------------------------------------------ header toggle
  function ensureHeaderToggle() {
    const container = document.querySelector('.chat-header .ch-toggles') || document.querySelector('.ch-toggles');
    let btn = document.getElementById('capv-ch-toggle');
    if (!container) {
      if (btn) btn.remove();
      if (open) closePopover();
      return;
    }
    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'capv-ch-toggle';
      btn.type = 'button';
      btn.className = 'capv-ch-toggle';
      btn.innerHTML = HEADER_ICON;
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (open) {
          closePopover();
          return;
        }
        open = true;
        document.dispatchEvent(new CustomEvent('bkc:popover-open', { detail: 'capv' }));
        renderPopover();
        fetchCapabilities();
      });
    }
    if (btn.parentElement !== container) container.appendChild(btn);
    btn.classList.toggle('capv-open', open);
    btn.title = open ? '收起 Skills 与 MCP' : '查看已安装的 Skills 与 MCP';
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function closePopover() {
    if (!open) return;
    open = false;
    detail = null;
    detailContent = '';
    detailError = '';
    detailLoading = false;
    const pop = document.getElementById('capv-popover');
    if (pop) pop.remove();
    ensureHeaderToggle();
  }

  // ------------------------------------------------------ popover
  function ensurePopover() {
    let pop = document.getElementById('capv-popover');
    if (pop) return pop;
    pop = document.createElement('div');
    pop.id = 'capv-popover';
    pop.classList.add('bkc-skin');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Skills 与 MCP');
    pop.innerHTML =
      '<div class="capv-head">' +
        '<span class="capv-title">能力</span>' +
        '<span class="capv-cwd" id="capv-cwd"></span>' +
        '<button class="capv-icon-btn" type="button" data-act="refresh" title="刷新" aria-label="刷新">' + REFRESH_ICON + '</button>' +
        '<button class="capv-icon-btn" type="button" data-act="close" title="关闭" aria-label="关闭">' + CLOSE_ICON + '</button>' +
      '</div>' +
      '<div class="capv-tabs" role="tablist">' +
        '<button class="capv-tab" type="button" role="tab" data-act="tab" data-tab="skills">Skills<span class="capv-tab-count" id="capv-count-skills"></span></button>' +
        '<button class="capv-tab" type="button" role="tab" data-act="tab" data-tab="mcp">MCP<span class="capv-tab-count" id="capv-count-mcp"></span></button>' +
      '</div>' +
      '<div class="capv-scopes" id="capv-scopes" role="group" aria-label="按范围筛选"></div>' +
      '<div class="capv-search">' + SEARCH_ICON +
        '<input id="capv-search-input" type="text" autocomplete="off" spellcheck="false" placeholder="搜索名称、描述或来源">' +
      '</div>' +
      '<div class="capv-body" id="capv-body"></div>';
    pop.addEventListener('click', onPopoverClick);
    pop.addEventListener('input', onPopoverInput);
    pop.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const t = e.target;
      if (!t || !t.classList || !t.classList.contains('capv-mcp')) return;
      e.preventDefault();
      toggleMcp(t.getAttribute('data-id'));
    });
    document.body.appendChild(pop);
    return pop;
  }

  function positionPopover(pop) {
    const btn = document.getElementById('capv-ch-toggle');
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const width = Math.max(280, Math.min(384, window.innerWidth - 16));
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width));
    const top = Math.max(8, Math.round(rect.bottom + 8));
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
    pop.style.width = width + 'px';
  }

  function renderPopover() {
    if (!open) return;
    const btn = document.getElementById('capv-ch-toggle');
    if (!btn) {
      open = false;
      const stale = document.getElementById('capv-popover');
      if (stale) stale.remove();
      return;
    }
    const pop = ensurePopover();
    positionPopover(pop);

    const cwdEl = pop.querySelector('#capv-cwd');
    const cwdName = data && data.cwd ? shortCwd(data.cwd) : '';
    cwdEl.textContent = cwdName ? '工作区 · ' + cwdName : '';
    cwdEl.title = data && data.cwd ? data.cwd : '';

    for (const t of pop.querySelectorAll('.capv-tab')) {
      const isOn = t.getAttribute('data-tab') === tab;
      t.classList.toggle('is-on', isOn);
      t.setAttribute('aria-selected', isOn ? 'true' : 'false');
    }
    const countSkills = pop.querySelector('#capv-count-skills');
    const countMcp = pop.querySelector('#capv-count-mcp');
    countSkills.textContent = data && Array.isArray(data.skills) ? String(data.skills.length) : '';
    countMcp.textContent = data && Array.isArray(data.mcp) ? String(data.mcp.length) : '';

    renderScopes(pop);

    const input = pop.querySelector('#capv-search-input');
    if (document.activeElement !== input && input.value !== query) input.value = query;
    input.placeholder = tab === 'mcp' ? '搜索 MCP 名称、命令或来源' : '搜索 Skill 名称、描述或来源';

    renderBody(pop);
  }

  function renderScopes(pop) {
    const el = pop.querySelector('#capv-scopes');
    if (!el) return;
    if (!data) { el.innerHTML = ''; return; }
    const list = (tab === 'mcp' ? data.mcp : data.skills) || [];
    const counts = { all: list.length, user: 0, project: 0, global: 0 };
    for (const item of list) {
      const key = item.scope || 'user';
      if (counts[key] != null) counts[key] += 1;
    }
    el.innerHTML = SCOPE_DEFS.map(([key, label]) =>
      '<button class="capv-scope' + (scope === key ? ' is-on' : '') + '" type="button" data-act="scope" data-scope="' + key + '">' +
        label + '<span class="capv-scope-count">' + counts[key] + '</span></button>').join('');
  }

  function renderBody(pop) {
    const body = pop.querySelector('#capv-body');
    if (!body) return;
    body.innerHTML = buildBodyHtml();
  }

  function renderBodyOnly() {
    const pop = document.getElementById('capv-popover');
    if (pop) renderBody(pop);
  }

  function matchQuery(item) {
    if (!query) return true;
    const q = query.toLowerCase();
    const fields = [
      item.name, item.description, item.source, item.pluginName,
      item.command, Array.isArray(item.args) ? item.args.join(' ') : '', item.url,
    ];
    return fields.some((x) => String(x || '').toLowerCase().includes(q));
  }

  function buildBodyHtml() {
    if (detail) return buildDetailHtml();
    if (!data) {
      if (error) return offlineHtml();
      return '<div class="capv-state">正在读取 Skills 与 MCP…</div>';
    }
    const baseList = (tab === 'mcp' ? data.mcp : data.skills) || [];
    const scoped = scope === 'all' ? baseList : baseList.filter((x) => (x.scope || 'user') === scope);
    const filtered = scoped.filter(matchQuery);
    let html = '';
    if (tab === 'mcp' && Array.isArray(data.warnings) && data.warnings.length) {
      html += '<div class="capv-warn">' + data.warnings.map((w) =>
        esc((w.source || w.file || '配置') + ' 解析失败：' + (w.error || ''))).join('<br>') + '</div>';
    }
    if (!filtered.length) {
      const empty = query ? '没有匹配的结果' : (tab === 'mcp' ? '未发现 MCP 配置' : '未发现已安装的 Skill');
      html += '<div class="capv-state">' + (scope !== 'all' && !query ? '「' + SCOPE_LABEL[scope] + '」分类下' + empty : empty) + '</div>';
      return html;
    }
    const groups = ['user', 'project', 'global'];
    for (const group of groups) {
      const items = filtered.filter((x) => (x.scope || 'user') === group);
      if (!items.length) continue;
      html += '<div class="capv-group"><div class="capv-group-title">' + SCOPE_LABEL[group] +
        '<span>' + items.length + '</span></div>';
      for (const item of items) {
        html += tab === 'mcp' ? mcpItemHtml(item) : skillItemHtml(item);
      }
      html += '</div>';
    }
    if (loading) html += '<div class="capv-loading-line">正在刷新…</div>';
    return html;
  }

  function offlineHtml() {
    return '<div class="capv-state err">' +
      '<div class="capv-state-title">未连接本地服务</div>' +
      '<div><code>127.0.0.1:18934</code>' + (error ? '（' + esc(error) + '）' : '') + '</div>' +
      '<div class="capv-state-tip">在会话顶部「better-kimi-codes」面板确认「能力查看」已启用，或重启 Kimi Code 后会自动拉起。</div>' +
      '</div>';
  }

  function skillItemHtml(s) {
    return '<button class="capv-item" type="button" data-act="skill" data-path="' + esc(s.path) + '" title="' + esc(s.path) + '">' +
      '<div class="capv-item-main">' +
        '<div class="capv-item-top">' +
          '<span class="capv-item-name">' + esc(s.name) + '</span>' +
          badge(s.scope) +
        '</div>' +
        (s.description ? '<div class="capv-item-desc">' + esc(s.description) + '</div>' : '') +
        '<div class="capv-item-src">' + esc(s.source) + '</div>' +
      '</div>' +
      '<span class="capv-chev">' + CHEV_ICON + '</span>' +
      '</button>';
  }

  function mcpItemHtml(m) {
    const isOpen = expanded.has(m.id);
    const cmd = [m.command].concat(Array.isArray(m.args) ? m.args : []).filter(Boolean).join(' ');
    const line = m.url || cmd || '（未配置命令或地址）';
    return '<div class="capv-item capv-mcp' + (m.enabled ? '' : ' off') + (isOpen ? ' expanded' : '') + '" role="button" tabindex="0" data-act="mcp" data-id="' + esc(m.id) + '">' +
      '<div class="capv-mcp-top">' +
        '<span class="capv-dot' + (m.enabled ? '' : ' off') + '" title="' + (m.enabled ? '已启用' : '已停用') + '"></span>' +
        '<span class="capv-item-name">' + esc(m.name) + '</span>' +
        '<span class="capv-badge transport">' + esc(m.transport) + '</span>' +
        badge(m.scope) +
        (m.pluginId && m.enabled === false ? '<span class="capv-badge off">已停用</span>' : '') +
        '<span class="capv-chev' + (isOpen ? ' open' : '') + '">' + CHEV_ICON + '</span>' +
      '</div>' +
      '<div class="capv-mcp-line" title="' + esc(line) + '">' + esc(line) + '</div>' +
      (isOpen ? buildMcpDetailHtml(m) : '') +
      '</div>';
  }

  function kv(label, valueHtml) {
    return '<div class="capv-kv"><span class="capv-k">' + esc(label) + '</span><span class="capv-v">' + valueHtml + '</span></div>';
  }

  function chips(keys) {
    if (!keys || !keys.length) return '<span class="capv-muted">无</span>';
    return '<span class="capv-chips">' + keys.map((k) => '<span class="capv-chip">' + esc(k) + '</span>').join('') + '</span>';
  }

  function buildMcpDetailHtml(m) {
    let html = '<div class="capv-mcp-detail">';
    const cmd = [m.command].concat(Array.isArray(m.args) ? m.args : []).filter(Boolean).join(' ');
    if (cmd) html += kv('启动命令', '<code>' + esc(cmd) + '</code>');
    if (m.url) html += kv('地址', '<code>' + esc(m.url) + '</code>');
    if (m.pluginName) html += kv('来源', '插件 · ' + esc(m.pluginName));
    if (m.cwd) html += kv('工作目录', '<code>' + esc(m.cwd) + '</code>');
    html += kv('环境变量', chips(m.envKeys));
    if (m.headerKeys.length) html += kv('请求头', chips(m.headerKeys));
    if (m.enabledTools.length) html += kv('允许工具', chips(m.enabledTools));
    if (m.disabledTools.length) html += kv('禁用工具', chips(m.disabledTools));
    if (m.toolTimeoutMs) html += kv('超时', esc(String(m.toolTimeoutMs)) + ' ms');
    if (m.file) html += kv('配置文件', '<code>' + esc(m.file) + '</code>');
    html += '<div class="capv-mcp-note">环境变量与请求头的值已隐藏，仅显示键名。</div>';
    html += '</div>';
    return html;
  }

  function buildDetailHtml() {
    let html = '<div class="capv-detail">' +
      '<div class="capv-detail-head">' +
        '<button class="capv-back" type="button" data-act="back">' + BACK_ICON + '返回</button>' +
        badge(detail.scope) +
      '</div>' +
      '<div class="capv-detail-name">' + esc(detail.name) + '</div>' +
      (detail.description ? '<div class="capv-detail-desc">' + esc(detail.description) + '</div>' : '') +
      '<div class="capv-detail-path" title="' + esc(detail.path) + '">' + esc(detail.path) + '</div>';
    if (detailLoading) html += '<div class="capv-state">正在读取 SKILL.md…</div>';
    else if (detailError) html += '<div class="capv-state err">' + esc(detailError) + '</div>';
    else html += '<pre class="capv-pre">' + esc(detailContent) + '</pre>';
    html += '</div>';
    return html;
  }

  function onPopoverClick(e) {
    const el = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
    if (!el) return;
    const act = el.getAttribute('data-act');
    if (act === 'close') { closePopover(); return; }
    if (act === 'refresh') { fetchCapabilities(); return; }
    if (act === 'tab') {
      const next = el.getAttribute('data-tab') === 'mcp' ? 'mcp' : 'skills';
      if (next === tab && !detail) return;
      tab = next;
      scope = 'all';
      detail = null;
      detailContent = '';
      detailError = '';
      detailLoading = false;
      expanded = new Set();
      query = '';
      const pop = document.getElementById('capv-popover');
      const input = pop && pop.querySelector('#capv-search-input');
      if (input) input.value = '';
      if (pop) renderPopover();
      return;
    }
    if (act === 'scope') {
      const next = el.getAttribute('data-scope') || 'all';
      if (!SCOPE_LABEL[next] && next !== 'all') return;
      scope = next;
      detail = null;
      detailContent = '';
      detailError = '';
      detailLoading = false;
      const pop = document.getElementById('capv-popover');
      if (pop) renderPopover();
      return;
    }
    if (act === 'back') {
      detail = null;
      detailContent = '';
      detailError = '';
      detailLoading = false;
      const pop = document.getElementById('capv-popover');
      const body = pop && pop.querySelector('#capv-body');
      if (body) body.scrollTop = 0;
      renderBodyOnly();
      return;
    }
    if (act === 'skill') { openSkill(el.getAttribute('data-path') || ''); return; }
    if (act === 'mcp') {
      if (e.target.closest('.capv-mcp-detail')) return;
      toggleMcp(el.getAttribute('data-id') || '');
      return;
    }
  }

  function onPopoverInput(e) {
    if (!e.target || e.target.id !== 'capv-search-input') return;
    query = String(e.target.value || '').trim();
    renderBodyOnly();
  }

  function toggleMcp(id) {
    if (!id) return;
    if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
    renderBodyOnly();
  }

  function openSkill(filePath) {
    if (!filePath || !data || !Array.isArray(data.skills)) return;
    const skill = data.skills.find((s) => s.path === filePath);
    if (!skill) return;
    detail = skill;
    detailContent = '';
    detailError = '';
    detailLoading = true;
    const pop = document.getElementById('capv-popover');
    const body = pop && pop.querySelector('#capv-body');
    if (body) body.scrollTop = 0;
    renderBodyOnly();
    const sid = currentSessionId();
    fetch(API + '/api/skill?session=' + encodeURIComponent(sid) + '&path=' + encodeURIComponent(filePath), { cache: 'no-store' })
      .then((res) => res.json().then((bodyJson) => ({ ok: res.ok, body: bodyJson })))
      .then(({ ok, body: bodyJson }) => {
        if (!detail || detail.path !== filePath) return;
        detailLoading = false;
        if (ok && bodyJson && bodyJson.ok) detailContent = String(bodyJson.content || '');
        else detailError = String((bodyJson && bodyJson.error) || '读取失败');
        renderBodyOnly();
      })
      .catch((err) => {
        if (!detail || detail.path !== filePath) return;
        detailLoading = false;
        detailError = String((err && err.message) || err);
        renderBodyOnly();
      });
  }

  document.addEventListener('click', (e) => {
    if (!open) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    if (path.some((el) => el && (el.id === 'capv-popover' || el.id === 'capv-ch-toggle'))) return;
    const t = e.target;
    if (t && t.closest && (t.closest('#capv-popover') || t.closest('#capv-ch-toggle'))) return;
    closePopover();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePopover();
  });
  document.addEventListener('bkc:popover-open', (e) => {
    if (e.detail !== 'capv' && open) closePopover();
  });
  window.addEventListener('resize', () => {
    if (!open) return;
    const pop = document.getElementById('capv-popover');
    if (pop) positionPopover(pop);
  });

  setInterval(ensureHeaderToggle, 1500);
  ensureHeaderToggle();
})();
