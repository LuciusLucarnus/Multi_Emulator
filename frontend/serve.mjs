#!/usr/bin/env node
// Minimal static server for PolyCore. No dependencies.
// Serves /frontend/, /debugger/, /core/, /systems/, the demo ROMs under
// /tests/roms/ and the PSX plain-text test programs under /tests/psx/ from the
// repository root and redirects / to /frontend/.
// Usage: node frontend/serve.mjs   (PORT=3000 HOST=0.0.0.0 by default)

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const ALLOWED = ['/frontend', '/debugger', '/core', '/systems', '/tests/roms', '/tests/psx'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.nes': 'application/octet-stream',
  '.hex': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      pathname = '/';
    }

    if (pathname === '/' || pathname === '/frontend' || pathname === '/debugger') {
      res.writeHead(302, { Location: `${pathname === '/debugger' ? '/debugger' : '/frontend'}/` });
      res.end();
      return;
    }
    if (!ALLOWED.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    if (pathname.endsWith('/')) pathname += 'index.html';

    const filePath = path.resolve(ROOT, `.${pathname}`);
    if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    const info = await stat(filePath);
    if (info.isDirectory()) {
      res.writeHead(302, { Location: `${pathname}/` });
      res.end();
      return;
    }
    const data = await readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } else {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Server error');
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`PolyCore dev server running: http://localhost:${PORT}/frontend/`);
});
