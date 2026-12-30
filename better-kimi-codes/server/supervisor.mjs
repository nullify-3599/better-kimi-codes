// Child-process supervisor for the three bundled components.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { COMPONENTS, PLUGIN_ROOT, log, saveState } from './config.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function killPid(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 8000 });
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch {
    try { process.kill(pid); } catch { /* already gone */ }
  }
}

export function createSupervisor({ state, getKimiPid }) {
  const children = new Map();
  const kimiPid = () => (typeof getKimiPid === 'function' ? Number(getKimiPid()) || 0 : 0);

  const compOf = (id) => COMPONENTS.find((c) => c.id === id);
  const entryPath = (comp) => path.join(PLUGIN_ROOT, comp.entry);
  const componentRoot = (comp) => path.resolve(path.dirname(entryPath(comp)), '..');

  async function health(comp) {
    try {
      const res = await fetch(`http://127.0.0.1:${comp.port}${comp.healthPath}`, {
        signal: AbortSignal.timeout(900),
        cache: 'no-store',
      });
      if (!res.ok) return { ok: false, pid: 0 };
      let data = null;
      try { data = await res.json(); } catch { /* ignore */ }
      return { ok: true, pid: data && Number.isInteger(data.pid) ? data.pid : 0 };
    } catch {
      return { ok: false, pid: 0 };
    }
  }

  async function start(id) {
    const comp = compOf(id);
    if (!comp) return { ok: false, error: '未知组件' };
    const existing = await health(comp);
    if (existing.ok) return { ok: true, already: true, pid: existing.pid };
    const entry = entryPath(comp);
    if (!fs.existsSync(entry)) return { ok: false, error: `缺少入口文件：${entry}` };
    const args = [entry];
    if ((id === 'workbuddy-links' || id === 'preview-plus') && kimiPid() > 0) {
      args.push('--watch-pid', String(kimiPid()));
    }
    const child = spawn(process.execPath, args, {
      cwd: componentRoot(comp),
      windowsHide: true,
      stdio: 'ignore',
      env: { ...process.env },
    });
    const rec = { child, pid: child.pid };
    children.set(id, rec);
    child.on('exit', (code, signal) => {
      if (children.get(id) === rec) children.delete(id);
      log(`component ${id} exited (code=${code}${signal ? `, signal=${signal}` : ''})`);
    });
    child.on('error', (error) => log(`component ${id} spawn error: ${error?.message ?? error}`));

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      await sleep(300);
      const now = await health(comp);
      if (now.ok) {
        log(`component ${id} started (pid ${now.pid || child.pid})`);
        return { ok: true, pid: now.pid || child.pid };
      }
      if (child.exitCode !== null) {
        return { ok: false, error: `组件启动后立即退出（code ${child.exitCode}）` };
      }
    }
    return { ok: false, error: '启动超时（15 秒内健康检查未通过）' };
  }

  async function stop(id) {
    const comp = compOf(id);
    if (!comp) return { ok: false, error: '未知组件' };
    const rec = children.get(id);
    if (rec) {
      killPid(rec.pid);
      children.delete(id);
    }
    let h = await health(comp);
    if (h.ok && h.pid) killPid(h.pid);
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      await sleep(250);
      h = await health(comp);
      if (!h.ok) break;
      if (h.pid) killPid(h.pid);
    }
    const after = await health(comp);
    if (after.ok) return { ok: false, error: `端口 ${comp.port} 仍被占用（pid ${after.pid || '未知'}）` };
    log(`component ${id} stopped`);
    return { ok: true };
  }

  async function restart(id) {
    const stopped = await stop(id);
    if (!stopped.ok) return stopped;
    return start(id);
  }

  async function setEnabled(id, enabled) {
    const comp = compOf(id);
    if (!comp) return { ok: false, error: '未知组件' };
    state.components[id] = { ...(state.components[id] || {}), enabled: !!enabled };
    saveState(state);
    if (enabled) return start(id);
    return stop(id);
  }

  async function status() {
    return Promise.all(COMPONENTS.map(async (comp) => {
      const h = await health(comp);
      return {
        id: comp.id,
        name: comp.name,
        port: comp.port,
        enabled: state.components[comp.id]?.enabled !== false,
        running: h.ok,
        pid: h.pid || 0,
        entryExists: fs.existsSync(entryPath(comp)),
      };
    }));
  }

  async function componentPids() {
    const out = [];
    for (const comp of COMPONENTS) {
      const h = await health(comp);
      if (h.ok && h.pid) out.push(h.pid);
    }
    return out;
  }

  async function startEnabled() {
    for (const comp of COMPONENTS) {
      const enabled = state.components[comp.id]?.enabled !== false;
      if (enabled) {
        start(comp.id)
          .then((r) => { if (!r.ok) log(`component ${comp.id} start failed: ${r.error}`); })
          .catch((error) => log(`component ${comp.id} start error: ${error?.message ?? error}`));
      } else {
        stop(comp.id).catch(() => {});
      }
    }
  }

  async function stopAll() {
    await Promise.all(COMPONENTS.map((comp) => stop(comp.id).catch(() => {})));
  }

  return { health, start, stop, restart, setEnabled, status, componentPids, startEnabled, stopAll };
}
