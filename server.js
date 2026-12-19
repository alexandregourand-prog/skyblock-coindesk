import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SkyBlockEngine } from './src/engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 3456);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const engine = new SkyBlockEngine();

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url || '/', `http://localhost:${PORT}`);
  const pathname = parsed.pathname;

  // === API ROUTES ===
  if (pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      tickCount: engine.tickCount,
      pollIntervalSec: Math.round(engine.pollIntervalMs / 1000),
      clients: engine.clients.size,
      lastFastTickAt: engine.lastFastTickAt
    });
  }

  if (pathname === '/api/snapshot') {
    if (!engine.snapshot) {
      return sendJson(res, 503, { error: 'Warming up live SkyBlock feeds...' });
    }
    return sendJson(res, 200, engine.snapshot);
  }

  if (pathname === '/api/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(': connected\n\n');
    engine.addClient(res);

    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(heartbeat);
      }
    }, 15_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      engine.removeClient(res);
    });
    return;
  }

  if (pathname === '/api/refresh' && req.method === 'POST') {
    const snap = await engine.forceRefresh();
    return sendJson(res, 200, { ok: true, tickCount: engine.tickCount, generatedAt: snap?.meta?.generatedAt });
  }

  if (pathname === '/api/config' && req.method === 'POST') {
    let rawBody = '';
    req.on('data', (chunk) => {
      rawBody += chunk;
      if (rawBody.length > 4096) req.destroy();
    });
    req.on('end', () => {
      try {
        const body = JSON.parse(rawBody || '{}');
        const sec = engine.setPollInterval(body.pollIntervalSec);
        sendJson(res, 200, { ok: true, pollIntervalSec: sec });
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON payload' });
      }
    });
    return;
  }

  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    return res.end();
  }

  if (pathname === '/api/detail' || pathname.startsWith('/api/item/')) {
    try {
      const tag =
        pathname === '/api/detail'
          ? parsed.searchParams.get('tag') || ''
          : decodeURIComponent(pathname.slice('/api/item/'.length));
      if (!tag) return sendJson(res, 400, { error: 'Missing item tag' });
      const detail = await engine.getItemDetail(tag);
      return sendJson(res, 200, detail);
    } catch (err) {
      console.error('[SkyBlockTracker] Detail endpoint error:', err);
      return sendJson(res, 500, { error: 'Failed to load item detail' });
    }
  }

  // === STATIC FRONTEND FILES ===
  const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, relPath);
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    console.warn('[SkyBlockTracker] 403 blocked path:', pathname);
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.readFile(fullPath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    const ext = path.extname(fullPath);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(content);
  });
});

server.on('error', (err) => {
  if (err?.code === 'EADDRINUSE') {
    console.error(`[SkyBlockTracker] Port ${PORT} is already in use (another SkyBlock CoinDesk window may already be running).`);
    console.error(`[SkyBlockTracker] Close the other terminal window or open http://127.0.0.1:${PORT} in your browser.`);
    process.exit(1);
  }
  console.error('[SkyBlockTracker] Server error:', err);
  process.exit(1);
});

console.log('[SkyBlockTracker] Warming up live Hypixel, Coflnet, NEU, SkyHanni & SkyHelper feeds...');
engine.start().then(() => {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[SkyBlockTracker] Live server listening on http://0.0.0.0:${PORT} (poll cadence: ${engine.pollIntervalMs / 1000}s)`);
  });
}).catch((err) => {
  console.error('[SkyBlockTracker] Startup error:', err);
  process.exit(1);
});
