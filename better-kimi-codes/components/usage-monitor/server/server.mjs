import http from 'node:http';
import { collectSummary, collectSessions, collectSessionDetail } from '../lib/collect.mjs';

const PORT = Number(process.env.USAGE_MONITOR_PORT || 18932);
const HOST = '127.0.0.1';

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
  });
  res.end(text);
}

function isLoopbackHost(value) {
  const host = String(value || '').split(':')[0].toLowerCase();
  return host === '127.0.0.1' || host === 'localhost';
}

const server = http.createServer((req, res) => {
  if (!isLoopbackHost(req.headers.host)) {
    sendJson(res, 403, { error: 'forbidden host' });
    return;
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, HEAD, OPTIONS',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '600',
      'content-length': '0',
    });
    res.end();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'method not allowed' });
    return;
  }
  let pathname = '/';
  try {
    pathname = decodeURIComponent(new URL(req.url || '/', `http://${HOST}:${PORT}`).pathname);
  } catch {
    sendJson(res, 400, { error: 'bad request' });
    return;
  }

  try {
    if (pathname === '/api/health') {
      sendJson(res, 200, { ok: true, pid: process.pid, port: PORT });
      return;
    }
    if (pathname === '/api/summary') {
      sendJson(res, 200, collectSummary());
      return;
    }
    if (pathname === '/api/sessions') {
      sendJson(res, 200, { sessions: collectSessions() });
      return;
    }
    const detailMatch = /^\/api\/session\/([A-Za-z0-9_-]+)$/.exec(pathname);
    if (detailMatch) {
      const detail = collectSessionDetail(detailMatch[1]);
      if (!detail) {
        sendJson(res, 404, { error: 'session not found' });
        return;
      }
      sendJson(res, 200, detail);
      return;
    }
    sendJson(res, 404, { error: 'not found' });
  } catch (error) {
    sendJson(res, 500, { error: String(error?.message || error) });
  }
});

server.on('error', (error) => {
  console.error(`[usage-monitor] server error: ${error?.message || error}`);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`[usage-monitor] listening on http://${HOST}:${PORT}/`);
});
