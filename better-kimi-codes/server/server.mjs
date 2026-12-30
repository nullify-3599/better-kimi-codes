// Local management service for better-kimi-codes (127.0.0.1:18930).
import http from 'node:http';
import {
  COMPONENTS, HOST, PORT, REPO, REPO_URL, ensureStateDir, hostOfRequest, isAllowedHost, loadState, log,
} from './config.mjs';
import { createSupervisor } from './supervisor.mjs';
import { createUpdater, readVersionDoc } from './updater.mjs';

ensureStateDir();
const state = loadState();

const watchArg = process.argv.indexOf('--watch-pid');
let watchPid = watchArg >= 0 ? Number(process.argv[watchArg + 1]) : 0;
if (!Number.isInteger(watchPid) || watchPid <= 0 || watchPid === process.pid) watchPid = 0;

const supervisor = createSupervisor({ state, getKimiPid: () => watchPid });
const updater = createUpdater({ getComponentPids: () => supervisor.componentPids(), getKimiPid: () => watchPid });

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

function bearerOk(req) {
  const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
  return m !== null && m[1].trim() === state.token;
}

function allowedOrigin(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw === 'app://renderer' || raw === 'app://kimi-code') return raw;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return '';
    return url.origin;
  } catch { return ''; }
}

function originForbidden(req) {
  const origin = req.headers.origin;
  if (origin === undefined) return false;
  return !allowedOrigin(origin);
}

function applyCors(req, res) {
  const origin = allowedOrigin(req.headers.origin);
  if (!origin) return '';
  res.setHeader('access-control-allow-origin', origin);
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  res.setHeader('access-control-allow-headers', 'authorization, content-type');
  res.setHeader('access-control-max-age', '600');
  res.setHeader('vary', 'origin');
  if (req.headers['access-control-request-private-network'] === 'true') {
    res.setHeader('access-control-allow-private-network', 'true');
  }
  return origin;
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('request body too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function api(req, res, pathname) {
  const method = req.method || 'GET';
  let body = {};
  if (method === 'POST') {
    const raw = await readBody(req);
    if (raw.trim()) {
      try { body = JSON.parse(raw); } catch { return json(res, 400, { ok: false, error: 'invalid json' }); }
    }
  }

  if (method === 'GET' && pathname === '/api/status') {
    const vdoc = readVersionDoc();
    const rows = await supervisor.status();
    const components = rows.map((row) => ({
      ...row,
      version: (vdoc.components && vdoc.components[row.id]) || '',
    }));
    return json(res, 200, {
      ok: true,
      version: vdoc.version,
      repo: REPO,
      repoUrl: REPO_URL,
      components,
      update: updater.getState(),
    });
  }

  if (method === 'POST' && pathname === '/api/watch-pid') {
    const pid = Number(body.pid);
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
      watchPid = pid;
      log(`watch Kimi Code pid -> ${watchPid}`);
    }
    return json(res, 200, { ok: true, watchPid });
  }

  if (method === 'GET' && pathname === '/api/update/check') {
    try {
      const result = await updater.checkForUpdate();
      return json(res, 200, result);
    } catch (error) {
      return json(res, 502, { ok: false, error: String(error?.message ?? error) });
    }
  }

  if (method === 'POST' && pathname === '/api/update/apply') {
    try {
      const result = await updater.startUpdate();
      return json(res, 200, result);
    } catch (error) {
      return json(res, 409, { ok: false, error: String(error?.message ?? error) });
    }
  }

  const compMatch = /^\/api\/component\/([a-z0-9-]+)\/(start|stop|restart|enabled)$/.exec(pathname);
  if (method === 'POST' && compMatch) {
    const id = compMatch[1];
    const action = compMatch[2];
    if (!COMPONENTS.some((c) => c.id === id)) return json(res, 404, { ok: false, error: '未知组件' });
    let result;
    if (action === 'enabled') result = await supervisor.setEnabled(id, body.enabled === true);
    else if (action === 'start') result = await supervisor.start(id);
    else if (action === 'stop') result = await supervisor.stop(id);
    else result = await supervisor.restart(id);
    return json(res, 200, { ok: result.ok !== false, ...result });
  }

  return json(res, 404, { ok: false, error: 'not found' });
}

const server = http.createServer(async (req, res) => {
  try {
    if (!isAllowedHost(hostOfRequest(req))) return json(res, 403, { error: 'forbidden host' });
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    const pathname = url.pathname;

    if (req.method === 'OPTIONS') {
      if (!applyCors(req, res)) return json(res, 403, { error: 'forbidden origin' });
      res.writeHead(204, { 'content-length': '0' });
      return res.end();
    }

    if (pathname === '/healthz') {
      return json(res, 200, { ok: true, pid: process.pid, version: readVersionDoc().version, app: 'better-kimi-codes' });
    }

    if (pathname === '/api/panel-token' && req.method === 'GET') {
      if (originForbidden(req)) return json(res, 403, { error: 'forbidden origin' });
      applyCors(req, res);
      return json(res, 200, { token: state.token, port: PORT });
    }

    if (pathname === '/api/public-config' && req.method === 'GET') {
      if (originForbidden(req)) return json(res, 403, { error: 'forbidden origin' });
      applyCors(req, res);
      const components = {};
      for (const comp of COMPONENTS) {
        components[comp.id] = { enabled: state.components[comp.id]?.enabled !== false };
      }
      return json(res, 200, { version: readVersionDoc().version, components });
    }

    if (pathname.startsWith('/api/')) {
      if (originForbidden(req)) return json(res, 403, { error: 'forbidden origin' });
      applyCors(req, res);
      if (!bearerOk(req)) return json(res, 401, { error: 'unauthorized' });
      return await api(req, res, pathname);
    }

    return json(res, 404, { error: 'not found' });
  } catch (error) {
    log(`request error: ${error?.stack ?? error}`);
    if (!res.headersSent) return json(res, 500, { error: String(error?.message ?? error) });
    res.destroy();
  }
});

function startWatching() {
  const check = async () => {
    if (!watchPid) return;
    try {
      process.kill(watchPid, 0);
    } catch (error) {
      if (error && error.code === 'EPERM') return;
      log(`watched Kimi Code process ${watchPid} exited; stopping components and hub`);
      await supervisor.stopAll();
      process.exit(0);
    }
  };
  const timer = setInterval(check, 3000);
  timer.unref?.();
  check();
}

server.on('error', (error) => {
  log(`server error: ${error?.message ?? error}`);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  log(`better-kimi-codes listening on http://${HOST}:${PORT} (version ${readVersionDoc().version}, watch=${watchPid || 'none'})`);
  startWatching();
  supervisor.startEnabled();
});

process.on('SIGINT', async () => { await supervisor.stopAll(); process.exit(0); });
process.on('SIGTERM', async () => { await supervisor.stopAll(); process.exit(0); });
process.on('uncaughtException', (error) => log(`uncaughtException: ${error?.stack ?? error}`));
process.on('unhandledRejection', (reason) => log(`unhandledRejection: ${reason?.stack ?? reason}`));
