import { Hono } from 'hono';
import {
  isValidPostgresUri,
  migrateDatabase,
  testDatabaseConnection,
  type DatabaseProvider,
  type MigrationDirection,
} from '../db.js';
import type { AppContext } from '../server.js';

export function createSettingsRouter(ctx: AppContext): Hono {
  const app = new Hono();

  app.get('/', async (c) => {
    return c.json({
      settings: await ctx.db.getSettings(),
      trustpositif_count: ctx.trustPositif.getCount(),
    });
  });

  app.put('/', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const patch: Record<string, unknown> = {};

    if (body.copy_format === 'https' || body.copy_format === 'bare') {
      patch.copy_format = body.copy_format;
    }
    if (typeof body.concurrency === 'number' && body.concurrency >= 1 && body.concurrency <= 60) {
      patch.concurrency = body.concurrency;
    }
    if (typeof body.timeout_ms === 'number' && body.timeout_ms >= 2000 && body.timeout_ms <= 30000) {
      patch.timeout_ms = body.timeout_ms;
    }
    if (typeof body.claimer_name === 'string') {
      patch.claimer_name = body.claimer_name.trim() || 'me';
    }
    if (typeof body.urlscan_api_key === 'string') {
      patch.urlscan_api_key = body.urlscan_api_key.trim();
    }
    if (typeof body.dns_check_enabled === 'boolean') {
      patch.dns_check_enabled = body.dns_check_enabled;
    }
    if (typeof body.dns_filter_server === 'string') {
      patch.dns_filter_server = body.dns_filter_server.trim();
    }
    if (typeof body.trustpositif_source_url === 'string' && body.trustpositif_source_url.trim()) {
      patch.trustpositif_source_url = body.trustpositif_source_url.trim();
    }
    if (typeof body.auto_pivot_default === 'boolean') {
      patch.auto_pivot_default = body.auto_pivot_default;
    }
    if (
      typeof body.auto_pivot_max_depth === 'number' &&
      !Number.isNaN(body.auto_pivot_max_depth) &&
      body.auto_pivot_max_depth >= 0 &&
      body.auto_pivot_max_depth <= 20
    ) {
      patch.auto_pivot_max_depth = Math.trunc(body.auto_pivot_max_depth);
    }
    if (
      typeof body.auto_pivot_max_domains === 'number' &&
      !Number.isNaN(body.auto_pivot_max_domains) &&
      body.auto_pivot_max_domains >= 10 &&
      body.auto_pivot_max_domains <= 5000
    ) {
      patch.auto_pivot_max_domains = Math.trunc(body.auto_pivot_max_domains);
    }
    if (
      typeof body.auto_pivot_min_score === 'number' &&
      !Number.isNaN(body.auto_pivot_min_score) &&
      body.auto_pivot_min_score >= 0 &&
      body.auto_pivot_min_score <= 100
    ) {
      patch.auto_pivot_min_score = Math.trunc(body.auto_pivot_min_score);
    }
    if (
      typeof body.auto_pivot_osint_delay_ms === 'number' &&
      !Number.isNaN(body.auto_pivot_osint_delay_ms) &&
      body.auto_pivot_osint_delay_ms >= 200 &&
      body.auto_pivot_osint_delay_ms <= 5000
    ) {
      patch.auto_pivot_osint_delay_ms = Math.trunc(body.auto_pivot_osint_delay_ms);
    }

    const updated = await ctx.db.setSettings(patch);
    return c.json({ settings: updated });
  });

  // Database Backend Management (SQLite / Supabase Postgres)
  app.get('/database', (c) => {
    return c.json({
      database: ctx.getDatabaseInfo(),
      active_jobs: ctx.jobs.hasActiveJobs(),
    });
  });

  app.post('/database/test', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      provider?: string;
      supabase_url?: string;
    };
    const provider: DatabaseProvider =
      body.provider === 'supabase' || body.provider === 'sqlite'
        ? body.provider
        : ctx.dbConfig.provider;
    const rawUri = typeof body.supabase_url === 'string' ? body.supabase_url.trim() : '';
    const supabaseUrl = rawUri || ctx.dbConfig.supabase_url;

    const result = await testDatabaseConnection(
      { provider, supabase_url: supabaseUrl },
      ctx.dataDir
    );
    return c.json(result, result.ok ? 200 : 400);
  });

  app.put('/database', async (c) => {
    if (ctx.jobs.hasActiveJobs()) {
      return c.json(
        { error: 'Cannot switch database while a scan or sync job is running' },
        409
      );
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      provider?: string;
      supabase_url?: string;
    };

    if (body.provider !== 'sqlite' && body.provider !== 'supabase') {
      return c.json({ error: 'provider harus "sqlite" atau "supabase"' }, 400);
    }

    const rawUri = typeof body.supabase_url === 'string' ? body.supabase_url.trim() : '';
    const nextUrl = rawUri || ctx.dbConfig.supabase_url;

    if (body.provider === 'supabase' && !isValidPostgresUri(nextUrl)) {
      return c.json(
        { error: 'Supabase Postgres URI wajib diisi dan diawali postgres:// atau postgresql://' },
        400
      );
    }

    try {
      const database = await ctx.switchDatabase({
        provider: body.provider,
        supabase_url: nextUrl,
      });
      return c.json({ database });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to connect to database' },
        400
      );
    }
  });

  app.post('/database/migrate', async (c) => {
    if (ctx.jobs.hasActiveJobs()) {
      return c.json(
        { error: 'Cannot migrate database while a scan or sync job is running' },
        409
      );
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      direction?: string;
      supabase_url?: string;
    };

    if (
      body.direction !== 'sqlite_to_supabase' &&
      body.direction !== 'supabase_to_sqlite'
    ) {
      return c.json(
        { error: 'direction harus "sqlite_to_supabase" atau "supabase_to_sqlite"' },
        400
      );
    }

    const rawUri = typeof body.supabase_url === 'string' ? body.supabase_url.trim() : '';
    const supabaseUrl = rawUri || ctx.dbConfig.supabase_url;
    if (!isValidPostgresUri(supabaseUrl)) {
      return c.json(
        { error: 'Supabase Postgres URI wajib diisi sebelum migrasi' },
        400
      );
    }

    try {
      const result = await migrateDatabase(
        body.direction as MigrationDirection,
        { provider: ctx.dbConfig.provider, supabase_url: supabaseUrl },
        ctx.dataDir
      );
      await ctx.trustPositif.refreshFromDb();
      return c.json({ result });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Database migration failed' },
        400
      );
    }
  });

  // Keywords CRUD
  app.get('/keywords', async (c) => {
    return c.json({ keywords: await ctx.db.listKeywords(false) });
  });

  app.post('/keywords', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      term?: string;
      category?: string;
      weight?: number;
    };
    if (!body.term || !body.term.trim()) {
      return c.json({ error: 'Kata kunci wajib diisi' }, 400);
    }
    try {
      const keyword = await ctx.db.addKeyword(
        body.term,
        body.category ?? 'judol',
        Number(body.weight ?? 15)
      );
      return c.json({ keyword }, 201);
    } catch {
      return c.json({ error: 'Kata kunci sudah ada' }, 409);
    }
  });

  app.put('/keywords/:id', async (c) => {
    const id = Number.parseInt(c.req.param('id'), 10);
    if (Number.isNaN(id)) return c.json({ error: 'ID tidak valid' }, 400);
    const body = (await c.req.json().catch(() => ({}))) as {
      term?: string;
      category?: string;
      weight?: number;
      enabled?: boolean;
    };
    const updated = await ctx.db.updateKeyword(id, body);
    if (!updated) return c.json({ error: 'Keyword tidak ditemukan' }, 404);
    return c.json({ keyword: updated });
  });

  app.delete('/keywords/:id', async (c) => {
    const id = Number.parseInt(c.req.param('id'), 10);
    if (Number.isNaN(id)) return c.json({ error: 'ID tidak valid' }, 400);
    const ok = await ctx.db.deleteKeyword(id);
    if (!ok) return c.json({ error: 'Keyword tidak ditemukan' }, 404);
    return c.json({ deleted: true });
  });

  // Blacklist CRUD
  app.get('/blacklist', async (c) => {
    return c.json({ blacklist: await ctx.db.listBlacklist() });
  });

  app.post('/blacklist', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      domain?: string;
      reason?: string;
    };
    if (!body.domain || !body.domain.trim()) {
      return c.json({ error: 'Domain blacklist wajib diisi' }, 400);
    }
    const item = await ctx.db.addBlacklist(body.domain, body.reason ?? 'custom');
    return c.json({ item }, 201);
  });

  app.delete('/blacklist/:id', async (c) => {
    const id = Number.parseInt(c.req.param('id'), 10);
    if (Number.isNaN(id)) return c.json({ error: 'ID tidak valid' }, 400);
    const ok = await ctx.db.deleteBlacklist(id);
    if (!ok) return c.json({ error: 'Blacklist tidak ditemukan' }, 404);
    return c.json({ deleted: true });
  });

  // TrustPositif Sync
  app.get('/trustpositif/status', async (c) => {
    const settings = await ctx.db.getSettings();
    return c.json({
      count: ctx.trustPositif.getCount(),
      last_sync: settings.trustpositif_last_sync,
      source_url: settings.trustpositif_source_url,
    });
  });

  app.post('/trustpositif/sync', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { source_url?: string };
    const settings = await ctx.db.getSettings();
    const url = (body.source_url || settings.trustpositif_source_url).trim();
    const job = await ctx.jobs.startTrustPositifSyncJob(url);
    return c.json({ job });
  });

  return app;
}
