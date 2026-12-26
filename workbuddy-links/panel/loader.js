(() => {
  if (window.__wkblInjected) return;
  window.__wkblInjected = true;
  let V = '0';
  try {
    V = new URL(document.currentScript.src).searchParams.get('v') || '0';
  } catch (e) { /* 保底 */ }

  const ensureCss = () => {
    if (document.getElementById('wkbl-panel-css')) return;
    const link = document.createElement('link');
    link.id = 'wkbl-panel-css';
    link.rel = 'stylesheet';
    link.href = '/wkbl/panel.css?v=' + V;
    document.head.appendChild(link);
  };
  const ensureScript = () => {
    if (document.getElementById('wkbl-panel-js')) return;
    const s = document.createElement('script');
    s.id = 'wkbl-panel-js';
    s.src = '/wkbl/panel.js?v=' + V;
    document.head.appendChild(s);
  };

  let host = null;
  const mount = () => {
    if (!document.body) return false;
    if (!host) {
      host = document.createElement('div');
      host.id = 'wkbl-panel-host';
      host.__wkblBound = false;
    }
    if (host.parentElement !== document.body) document.body.appendChild(host);
    if (!document.getElementById('wkbl-dock-handle')) {
      const h = document.createElement('button');
      h.id = 'wkbl-dock-handle';
      h.type = 'button';
      h.title = '展开 WorkBuddy / Trae 面板';
      h.innerHTML = '<span class="wkbl-handle-chev">\u2039</span><span class="wkbl-handle-text">WorkBuddy / Trae</span>';
      document.body.appendChild(h);
    }
    return true;
  };

  let started = false;
  const start = () => {
    if (!document.head || !document.body) return false;
    ensureCss();
    mount();
    ensureScript();
    if (!started) {
      started = true;
      setInterval(() => { mount(); }, 1000);
    }
    return true;
  };
  if (!start()) {
    const t = setInterval(() => { if (start()) clearInterval(t); }, 400);
  }
})();
