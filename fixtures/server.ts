import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { FIXTURES } from './manifest.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PAGES_DIR = path.resolve(__dirname, 'pages');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

export interface FixtureServer {
  baseUrl: string;
  port: number;
  close: () => Promise<void>;
}

function renderIndexHtml(): string {
  const items = FIXTURES.map(
    (f) =>
      `<li><a href="${f.path}">${f.id}</a> — ${f.title} (${f.variant}, WCAG ${f.wcagCriteria.join(', ')})</li>`
  ).join('\n        ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>A11y-BBC Fixture Index</title>
</head>
<body>
  <main>
    <h1>A11y-BBC W3C APG Widget Fixtures</h1>
    <ul>
      ${items}
    </ul>
  </main>
</body>
</html>
`;
}

export async function startFixtureServer(port = 0): Promise<FixtureServer> {
  const server = http.createServer(async (req, res) => {
    try {
      const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(requestUrl.pathname);

      if (pathname === '/health') {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (pathname === '/' || pathname === '/index.html') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(renderIndexHtml());
        return;
      }

      const safeName = pathname.replace(/^\/+/, '');
      const resolvedPath = path.resolve(PAGES_DIR, safeName);
      if (
        !resolvedPath.startsWith(PAGES_DIR + path.sep) ||
        safeName.includes('..')
      ) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      const content = await readFile(resolvedPath);
      const ext = path.extname(resolvedPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(content);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal Server Error');
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const actualPort = address.port;
  const baseUrl = `http://127.0.0.1:${actualPort}`;

  const close = async (): Promise<void> => {
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });
  };

  return { baseUrl, port: actualPort, close };
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === __filename;

if (isDirectEntry) {
  void (async () => {
    const cliPort = Number(process.env.A11Y_BBC_PORT ?? process.argv[2] ?? 4173);
    const instance = await startFixtureServer(cliPort);
    console.log(`A11y-BBC fixture server listening on ${instance.baseUrl}`);

    const shutdown = async () => {
      await instance.close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  })();
}
