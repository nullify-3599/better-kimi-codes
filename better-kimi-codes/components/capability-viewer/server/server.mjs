import http from 'node:http';
import { collectCapabilities, readSkill } from '../lib/scan.mjs';

const PORT = Number(process.env.CAPABILITY_VIEWER_PORT || 18934);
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
  let url;
  try {
    url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  } catch {
    sendJson(res, 400, { error: 'bad request' });
    return;
  }
  const pathname = url.pathname;

  try {
    if (pathname === '/healthz' || pathname === '/api/health') {
      sendJson(res, 200, { ok: true, pid: process.pid, port: PORT });
      return;
    }
    if (pathname === '/api/capabilities') {
      const sessionId = url.searchParams.get('session') || '';
      sendJson(res, 200, collectCapabilities({ sessionId }));
      return;
    }
    if (pathname === '/api/skill') {
      const sessionId = url.searchParams.get('session') || '';
      const filePath = url.searchParams.get('path') || '';
      const result = readSkill(sessionId, filePath);
      if (!result) {
        sendJson(res, 404, { ok: false, error: 'skill not found' });
        return;
      }
      sendJson(res, result.ok ? 200 : 500, result);
      return;
    }
    sendJson(res, 404, { error: 'not found' });
  } catch (error) {
    sendJson(res, 500, { error: String(error?.message || error) });
  }
});

server.on('error', (error) => {
  console.error(`[capability-viewer] server error: ${error?.message || error}`);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`[capability-viewer] listening on http://${HOST}:${PORT}/`);
});
