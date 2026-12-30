(() => {
  if (window.__kcphInjected) return;
  window.__kcphInjected = true;
  const HUB = 'http://127.0.0.1:18930';
  let V = '0';
  try {
    V = new URL(document.currentScript.src).searchParams.get('v') || '0';
  } catch { /* 保底 */ }

  const ensureCss = () => {
    if (document.getElementById('kcph-panel-css')) return;
    const link = document.createElement('link');
    link.id = 'kcph-panel-css';
    link.rel = 'stylesheet';
    link.href = '/kcph/panel.css?v=' + V;
    document.head.appendChild(link);
  };
  const ensureScript = () => {
    if (document.getElementById('kcph-panel-js')) return;
    const s = document.createElement('script');
    s.id = 'kcph-panel-js';
    s.src = '/kcph/panel.js?v=' + V;
    document.head.appendChild(s);
  };

  const components = window.__kcphComponents || {};
  const loaded = {};

  const loadComponent = (id) => {
    if (loaded[id]) return;
    const src = components[id];
    if (!src) return;
    loaded[id] = true;
    const s = document.createElement('script');
    s.src = src;
    s.dataset.kcphComponent = id;
    document.head.appendChild(s);
  };

  let settled = false;
  let tries = 0;
  const resolveComponents = async () => {
    if (settled) return;
    tries += 1;
    try {
      const res = await fetch(HUB + '/api/public-config', { cache: 'no-store' });
      if (res.ok) {
        const cfg = await res.json();
        settled = true;
        const map = (cfg && cfg.components) || {};
        for (const id of Object.keys(components)) {
          const enabled = !map[id] || map[id].enabled !== false;
          if (enabled) loadComponent(id);
        }
        return;
      }
    } catch { /* hub 尚未就绪 */ }
    if (tries >= 6) {
      settled = true;
      for (const id of Object.keys(components)) loadComponent(id);
      return;
    }
    setTimeout(resolveComponents, 1000);
  };

  let started = false;
  const start = () => {
    if (!document.head) return false;
    ensureCss();
    ensureScript();
    resolveComponents();
    if (!started) started = true;
    return true;
  };
  if (!start()) {
    const t = setInterval(() => { if (start()) clearInterval(t); }, 400);
  }
})();
