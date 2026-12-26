// Local loopback service for preview-plus.
// The plugin only resolves file paths (relative -> absolute, line suffix,
// recent projects fallback). Rendering is done by Kimi Code's built-in preview.
import http from 'node:http';
import { ensureStateDir, loadState, log, PORT, HOST, STATE_DIR } from './config.mjs';
import { resolveRequest, lastHookCwd } from './resolve.mjs';
import { convertOffice } from './office.mjs';

const state = loadState();

const watchArg = process.argv.indexOf('--watch-pid');
const watchPid = watchArg >= 0 ? Number(process.argv[watchArg + 1]) : 0;
function startWatching() {
  if (!Number.isInteger(watchPid) || watchPid <= 0 || watchPid === process.pid) return;
  const check = () => {
    try { process.kill(watchPid, 0); }
    catch (error) {
      if (error && error.code === 'EPERM') return;
      log(`watched process ${watchPid} exited; shutting down preview bridge`);
      process.exit(0);
    }
  };
  const timer = setInterval(check, 3000);
  timer.unref?.();
  check();
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(text);
}

function readBody(req, limit = 512 * 1024) {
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
  return origin;
}

function isAllowedHost(hostHeader) {
  const host = String(hostHeader || '').trim().toLowerCase();
  return host === `${HOST}:${PORT}` || host === `localhost:${PORT}` || host === `[::1]:${PORT}`;
}

function bearerOk(req) {
  const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
  return m !== null && m[1].trim() === state.token;
}

async function handleApi(req, res, pathname) {
  const method = req.method || 'GET';
  if (method === 'POST' && pathname === '/api/client-log') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const safe = {
      stage: String(body.stage || '').slice(0, 80),
      detail: String(body.detail || '').slice(0, 600),
      roots: Number(body.roots) || 0,
      keys: Array.isArray(body.keys) ? body.keys.slice(0, 8).map((k) => Array.isArray(k) ? k.slice(0, 80) : []) : [],
    };
    log(`client diag ${JSON.stringify(safe)}`);
    return sendJson(res, 200, { ok: true });
  }
  if (method === 'POST' && pathname === '/api/office-preview') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const result = await convertOffice(body.path);
    if (!result.ok) return sendJson(res, result.status || 400, result);
    return sendJson(res, 200, result);
  }
  if (method === 'POST' && pathname === '/api/resolve') {
    const body = JSON.parse((await readBody(req)) || '{}');
    const cwd = typeof body.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : lastHookCwd(STATE_DIR);
    const roots = Array.isArray(body.roots) ? body.roots.filter((x) => typeof x === 'string' && x.trim()) : [];
    const result = resolveRequest({ raw: body.path, cwd, roots });
    if (!result.ok) return sendJson(res, result.code === 'notFound' ? 404 : 400, result);
    return sendJson(res, 200, result);
  }
  return sendJson(res, 404, { ok: false, error: 'not found' });
}

const server = http.createServer(async (req, res) => {
  try {
    if (!isAllowedHost(req.headers.host)) return sendJson(res, 403, { error: 'forbidden host' });
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    const pathname = url.pathname;

    if (req.method === 'OPTIONS') {
      if (!applyCors(req, res)) return sendJson(res, 403, { error: 'forbidden origin' });
      res.writeHead(204, { 'content-length': '0' });
      return res.end();
    }

    if (pathname === '/healthz') {
      return sendJson(res, 200, { ok: true, app: 'preview-plus', pid: process.pid });
    }

    if (pathname === '/api/panel-token' && req.method === 'GET') {
      if (!applyCors(req, res)) return sendJson(res, 403, { error: 'forbidden origin' });
      return sendJson(res, 200, { token: state.token, port: PORT });
    }

    if (pathname.startsWith('/api/')) {
      if (originForbidden(req)) return sendJson(res, 403, { error: 'forbidden origin' });
      applyCors(req, res);
      if (!bearerOk(req)) return sendJson(res, 401, { error: 'unauthorized' });
      return await handleApi(req, res, pathname);
    }

    return sendJson(res, 404, { error: 'not found' });
  } catch (error) {
    log(`request error: ${error?.stack ?? error}`);
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: String((error && error.message) || error) });
    else res.destroy();
  }
});

server.on('error', (error) => {
  log(`server error: ${error?.message ?? error}`);
  process.exit(1);
});
process.on('uncaughtException', (error) => {
  log(`uncaughtException: ${error?.stack ?? error}`);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  log(`unhandledRejection: ${reason?.stack ?? reason}`);
});
process.on('exit', (code) => log(`preview bridge exiting (code ${code})`));

ensureStateDir();
startWatching();
server.listen(PORT, HOST, () => {
  log(`preview-plus bridge listening on http://${HOST}:${PORT}`);
});
