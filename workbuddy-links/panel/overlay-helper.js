// Runs inside Kimi Code's model-picker overlay page (browser-overlay.html).
// The composer account chip asks it to switch the active model provider, so
// picking an account from another platform also moves the model picker there.
(() => {
  if (window.__wkblOverlayHelper) return;
  window.__wkblOverlayHelper = true;
  const CMD_KEY = 'wkbl.overlay.cmd';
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
