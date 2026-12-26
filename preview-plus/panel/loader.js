(() => {
  if (window.__pvppInjected) return;
  window.__pvppInjected = true;
  let V = '0';
  try {
    V = new URL(document.currentScript.src).searchParams.get('v') || '0';
  } catch { /* ignore */ }

  const ensureCss = () => {
    if (document.getElementById('pvpp-panel-css')) return;
    const link = document.createElement('link');
    link.id = 'pvpp-panel-css';
    link.rel = 'stylesheet';
    link.href = '/pvpp/panel.css?v=' + V;
    document.head.appendChild(link);
  };
  const ensureScript = () => {
    if (document.getElementById('pvpp-panel-js')) return;
    const s = document.createElement('script');
    s.id = 'pvpp-panel-js';
    s.src = '/pvpp/panel.js?v=' + V;
    document.head.appendChild(s);
  };

  const start = () => {
    if (!document.head || !document.body) return false;
    ensureCss();
    ensureScript();
    return true;
  };
  if (!start()) {
    const t = setInterval(() => { if (start()) clearInterval(t); }, 400);
  }
})();
