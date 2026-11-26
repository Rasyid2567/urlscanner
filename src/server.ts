import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve, type ServerType } from '@hono/node-server';
import { Hono } from 'hono';
import { APP_VERSION } from './config.js';
import type { AppDatabase } from './db.js';
import { createDomainsRouter } from './routes/domains.js';
import { createIngestRouter } from './routes/ingest.js';
import { createJobsRouter } from './routes/jobs.js';
import { createSettingsRouter } from './routes/settings.js';
import { JobManager } from './services/jobs.js';
import { TrustPositifService } from './services/trustpositif.js';

export interface AppContext {
  db: AppDatabase;
  trustPositif: TrustPositifService;
  jobs: JobManager;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function resolveWebDistDir(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, 'web'),
    path.resolve(here, '../dist/web'),
    path.resolve(process.cwd(), 'dist/web'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return null;
}

export function createContext(db: AppDatabase): AppContext {
  const trustPositif = new TrustPositifService(db);
  const jobs = new JobManager(db, trustPositif);
  return { db, trustPositif, jobs };
}

export function createApp(ctx: AppContext, webDistDir: string | null = resolveWebDistDir()): Hono {
  const app = new Hono();

  app.get('/api/health', (c) => {
    return c.json({
      status: 'ok',
      version: APP_VERSION,
      counts: ctx.db.getQueueCounts(),
    });
  });

  app.route('/api/domains', createDomainsRouter(ctx));
  app.route('/api/ingest', createIngestRouter(ctx));
  app.route('/api/jobs', createJobsRouter(ctx));
  app.route('/api/settings', createSettingsRouter(ctx));

  // Serve built SPA static assets and fallback
  app.get('*', (c) => {
    if (c.req.path.startsWith('/api/')) {
      return c.json({ error: 'Not found' }, 404);
    }
    if (!webDistDir) {
      return c.html(
        `<!doctype html><html><body style="font-family:sans-serif;padding:2rem;">
        <h1>URLScanner API Running</h1>
        <p>Frontend bundle belum tersedia di <code>dist/web</code>. Jalankan <code>npm run build:web</code> atau akses dev server Vite di port 5173.</p>
        </body></html>`,
        200
      );
    }

    const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
    const safeRel = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(webDistDir, safeRel);

    if (
      fullPath.startsWith(webDistDir) &&
      fs.existsSync(fullPath) &&
      fs.statSync(fullPath).isFile()
    ) {
      const ext = path.extname(fullPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const data = fs.readFileSync(fullPath);
      return c.body(data, 200, { 'Content-Type': contentType });
    }

    const indexHtml = fs.readFileSync(path.join(webDistDir, 'index.html'));
    return c.body(indexHtml, 200, { 'Content-Type': 'text/html; charset=utf-8' });
  });

  return app;
}

export function startHttpServer(
  app: Hono,
  host: string,
  port: number
): Promise<{ server: ServerType; port: number }> {
  return new Promise((resolve, reject) => {
    const server = serve(
      {
        fetch: app.fetch,
        hostname: host,
        port,
      },
      (info) => {
        resolve({ server, port: info.port });
      }
    );
    server.on('error', reject);
  });
}
