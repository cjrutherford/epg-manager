import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import * as http from 'node:http';
import {
  AngularNodeAppEngine,
  writeResponseToNodeResponse,
  isMainModule
} from '@angular/ssr/node';

const serverDistFolder = dirname(fileURLToPath(import.meta.url));
const browserDistFolder = resolve(serverDistFolder, '../browser');

const angularNodeAppEngine = new AngularNodeAppEngine({
  allowedHosts: ['*'],
  trustProxyHeaders: true,
});

// The public web server is also the Android app's API proxy. Its preflight
// and proxied responses must allow the same headers as the backend.
function corsHeaders(req: express.Request): Record<string, string> {
  const requested = req.get('Access-Control-Request-Headers')?.trim();
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': requested ||
      'Content-Type, Authorization, X-Viewer-Session, Range, Cache-Control, Last-Event-ID, If-None-Match, If-Modified-Since, X-Requested-With',
    'access-control-expose-headers': 'Accept-Ranges, Content-Length, Content-Range, Content-Type, ETag, Last-Modified, Location',
    'access-control-max-age': '86400',
  };
}

export function app(): express.Express {
  const server = express();
  server.set('trust proxy', true);

  // Enable CORS for mobile apps and external API clients
  server.use((req, res, next) => {
    for (const [name, value] of Object.entries(corsHeaders(req))) res.setHeader(name, value);
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  // Proxy /api, /files, and exported playlist/guide files to the backend API
  const apiHost = process.env['API_HOST'] || '127.0.0.1';
  const apiPort = parseInt(process.env['API_PORT'] || '4000', 10);

  server.use([
    '/api',
    '/files',
    '/playlist.m3u',
    '/channels.m3u',
    '/epg.xml',
    '/epg.xml.gz',
    '/guide.xml',
    '/guide.xml.gz'
  ], (req, res) => {
    const proxyReq = http.request({
      hostname: apiHost,
      port: apiPort,
      path: req.originalUrl,
      method: req.method,
      headers: { ...req.headers, host: `${apiHost}:${apiPort}` }
    }, (proxyRes) => {
      // Ensure CORS headers are also appended to the proxied response
      const headers = {
        ...proxyRes.headers,
        ...corsHeaders(req)
      };
      res.writeHead(proxyRes.statusCode || 500, headers);
      if (proxyRes.headers['content-type'] === 'text/event-stream') {
        res.flushHeaders();
      }
      proxyRes.pipe(res);
    });
    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        res.status(503).json({ error: 'Backend API unavailable', details: err.message });
      }
    });
    res.on('close', () => {
      if (!res.writableEnded) {
        proxyReq.destroy();
      }
    });
    if (['POST', 'PUT', 'PATCH'].includes(req.method || '')) {
      req.pipe(proxyReq);
    } else {
      proxyReq.end();
    }
  });

  // Serve static files from /browser
  server.get('*.*', express.static(browserDistFolder, {
    maxAge: '1y',
    setHeaders: (res, file) => {
      if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    }
  }));

  // All regular routes use the Angular engine
  server.get('*', (req, res, next) => {
    // Revalidate the application shell so a new release picks up its hashed bundles.
    res.setHeader('Cache-Control', 'no-cache');
    delete req.headers['x-forwarded-port'];
    delete req.headers['x-forwarded-server'];
    delete req.headers['x-forwarded-ssl'];
    delete req.headers['x-forwarded-uri'];
    delete req.headers['x-forwarded-prefix'];

    angularNodeAppEngine
      .handle(req, { server: 'express' })
      .then((response) => (response ? writeResponseToNodeResponse(response, res) : next()))
      .catch(next);
  });

  return server;
}

function run(): void {
  const port = process.env['PORT'] || 4000;

  // Start up the Node server
  const server = app();
  server.listen(port, () => {
    console.log(`Node Express server listening on http://localhost:${port}`);
  });
}

if (isMainModule(import.meta.url)) {
  run();
}
export default app;
