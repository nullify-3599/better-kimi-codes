(() => {
  if (window.__umonInjected) return;
  window.__umonInjected = true;
  let V = '0';
  try {
    V = new URL(document.currentScript.src).searchParams.get('v') || '0';
  } catch (e) { /* 保底 */ }

  const ensureCss = () => {
    if (document.getElementById('umon-panel-css')) return;
    const link = document.createElement('link');
    link.id = 'umon-panel-css';
    link.rel = 'stylesheet';
    link.href = '/umon/panel.css?v=' + V;
    document.head.appendChild(link);
  };
  const ensureScript = () => {
    if (document.getElementById('umon-panel-js')) return;
    const s = document.createElement('script');
    s.id = 'umon-panel-js';
    s.src = '/umon/panel.js?v=' + V;
    document.head.appendChild(s);
  };

  let host = null;
  let barHost = null;
  const mountPanel = () => {
    const col = document.querySelector('aside.side > .col');
    if (!col) return false;
    if (!host) {
      host = document.createElement('div');
      host.id = 'umon-panel-host';
      host.__umonBound = false;
    }
    const footer = col.querySelector('.side-footer');
    const placed = host.parentElement === col && (!footer || host.nextElementSibling === footer);
    if (!placed) footer ? col.insertBefore(host, footer) : col.appendChild(host);
    return true;
  };
  const mountBar = () => {
    const con = document.querySelector('.con');
    if (!con) return false;
    if (!barHost) {
      barHost = document.createElement('div');
      barHost.id = 'umon-chat-bar';
      barHost.style.display = 'none';
    }
    const header = con.querySelector(':scope > .chat-header');
    const ref = header ? header.nextSibling : con.firstChild;
    if (barHost.parentElement !== con || barHost.nextElementSibling !== ref) {
      con.insertBefore(barHost, ref);
    }
    return true;
  };
  const mount = () => {
    const a = mountPanel();
    const b = mountBar();
    return a || b;
  };

  let started = false;
  const start = () => {
    if (!document.head) return false;
    ensureCss();
    ensureScript();
    mount();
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
