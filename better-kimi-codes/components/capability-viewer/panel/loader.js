(() => {
  if (window.__capvInjected) return;
  window.__capvInjected = true;
  let V = '0';
  try {
    V = new URL(document.currentScript.src).searchParams.get('v') || '0';
  } catch { /* ignore */ }

  const ensureCss = () => {
    if (document.getElementById('capv-panel-css')) return;
    const link = document.createElement('link');
    link.id = 'capv-panel-css';
    link.rel = 'stylesheet';
    link.href = '/capv/panel.css?v=' + V;
    document.head.appendChild(link);
  };
  const ensureScript = () => {
    if (document.getElementById('capv-panel-js')) return;
    const s = document.createElement('script');
    s.id = 'capv-panel-js';
    s.src = '/capv/panel.js?v=' + V;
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
