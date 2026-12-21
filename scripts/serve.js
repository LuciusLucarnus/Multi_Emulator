#!/usr/bin/env node
/**
 * PolyCore – minimal static dev/preview server (zero dependencies).
 *
 * Usage:
 *   node scripts/serve.js [--port 3000] [--root <dir>]
 *
 * Without --root the project root is served and `/` redirects to
 * `/frontend/index.html` so the frontend's relative ES module imports work.
 * With `--root dist` (after `npm run build`) the built `index.html` is
 * served at `/`.
 */
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function parseArgs(argv) {
  const options = { port: Number(process.env.PORT) || 3000, root: PROJECT_ROOT };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      options.port = Number(argv[++i]);
    } else if (arg === '--root' && argv[i + 1]) {
      options.root = resolve(process.cwd(), argv[++i]);
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/serve.js [--port 3000] [--root <dir>]');
      process.exit(0);
    }
  }
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
    console.error(`Invalid port: ${options.port}`);
    process.exit(1);
  }
  return options;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.nes': 'application/octet-stream',
};

function send(response, status, body, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(body);
}

function resolveRequestPath(urlPath, root) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const normalized = normalize(decoded).replace(/^(\.\.[/\\])+/, '');
  const fullPath = resolve(root, `.${sep}${normalized}`);
  if (fullPath !== root && !fullPath.startsWith(root + sep)) return null;
  return fullPath;
}

export function startServer({ port = 3000, root = PROJECT_ROOT } = {}) {
  const rootDir = resolve(root);
  const frontendHtml = join(rootDir, 'frontend', 'index.html');
  const distHtml = join(rootDir, 'index.html');
  const defaultHtml = existsSync(distHtml) ? distHtml : frontendHtml;

  const server = createServer((request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      send(response, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
      return;
    }

    let pathname;
    try {
      pathname = new URL(request.url, 'http://localhost').pathname;
    } catch {
      send(response, 400, 'Bad Request');
      return;
    }

    // When the project root is served, `/` redirects to the frontend entry so
    // that its relative module imports (`../core/...`, `styles.css`) resolve.
    if (pathname === '/' && !existsSync(distHtml)) {
      response.writeHead(302, { Location: '/frontend/index.html', 'Cache-Control': 'no-store' });
      response.end();
      return;
    }

    let filePath;
    if (pathname === '/') {
      filePath = defaultHtml;
    } else {
      filePath = resolveRequestPath(pathname, rootDir);
      if (!filePath) {
        send(response, 403, 'Forbidden');
        return;
      }
      if (existsSync(filePath) && statSync(filePath).isDirectory()) {
        filePath = join(filePath, 'index.html');
      }
    }

    if (!existsSync(filePath)) {
      send(response, 404, `Not Found: ${pathname}`);
      return;
    }
    if (!filePath.startsWith(rootDir + sep) && filePath !== rootDir) {
      send(response, 403, 'Forbidden');
      return;
    }
    const stats = statSync(filePath);
    if (!stats.isFile()) {
      send(response, 404, 'Not Found');
      return;
    }

    const contentType = MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
    response.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stats.size,
      'Cache-Control': 'no-store',
    });
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    const stream = createReadStream(filePath);
    stream.on('error', () => {
      if (!response.headersSent) send(response, 500, 'Internal Server Error');
      else response.destroy();
    });
    stream.pipe(response);
  });

  return new Promise((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise);
    server.listen(port, '0.0.0.0', () => {
      server.off('error', rejectPromise);
      resolvePromise(server);
    });
  });
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(options.root)) {
    console.error(`Root directory not found: ${options.root}`);
    process.exit(1);
  }
  try {
    const server = await startServer(options);
    const shownRoot = relative(PROJECT_ROOT, options.root) || '.';
    console.log(`PolyCore server running at http://localhost:${options.port}/`);
    console.log(`Serving ${shownRoot} (Ctrl+C to stop)`);
    if (existsSync(join(options.root, 'index.html'))) {
      console.log('Open the URL above in a browser.');
    } else {
      console.log(`Open http://localhost:${options.port}/ (redirects to /frontend/index.html).`);
    }
    const shutdown = () => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 500).unref();
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    if (error && error.code === 'EADDRINUSE') {
      console.error(`Port ${options.port} is already in use. Try --port <other>.`);
    } else {
      console.error(`Failed to start server: ${error.message}`);
    }
    process.exit(1);
  }
}
