import { getSqliteDbPath, isValidPostgresUri } from './configStore.js';
import { createPgPool, PostgresDatabase } from './postgres.js';
import { SqliteDatabase } from './sqlite.js';
import type { ConnectionTestResult, DatabaseAdapter, DatabaseConfig } from './types.js';

export async function createDatabase(
  config: DatabaseConfig,
  dataDir: string
): Promise<DatabaseAdapter> {
  if (config.provider === 'supabase') {
    const uri = config.supabase_url.trim();
    if (!isValidPostgresUri(uri)) {
      throw new Error(
        'Supabase Postgres URI is missing or invalid (expected postgres:// or postgresql://).'
      );
    }
    const db = new PostgresDatabase(uri);
    try {
      await db.init();
      return db;
    } catch (err) {
      await db.close().catch(() => {});
      throw err;
    }
  }

  const db = new SqliteDatabase(getSqliteDbPath(dataDir));
  await db.init();
  return db;
}

export async function testDatabaseConnection(
  config: DatabaseConfig,
  dataDir: string
): Promise<ConnectionTestResult> {
  const started = Date.now();
  if (config.provider === 'sqlite') {
    const db = new SqliteDatabase(getSqliteDbPath(dataDir));
    try {
      await db.init();
      const row = db.db.prepare('SELECT COUNT(*) AS cnt FROM domains').get() as { cnt: number };
      return {
        ok: true,
        provider: 'sqlite',
        latency_ms: Date.now() - started,
        domain_count: row.cnt,
      };
    } catch (err) {
      return {
        ok: false,
        provider: 'sqlite',
        latency_ms: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      await db.close().catch(() => {});
    }
  }

  const uri = config.supabase_url.trim();
  if (!isValidPostgresUri(uri)) {
    return {
      ok: false,
      provider: 'supabase',
      latency_ms: Date.now() - started,
      error: 'Invalid Postgres URI (must start with postgres:// or postgresql://)',
    };
  }

  const pool = createPgPool(uri, 8000);
  try {
    await pool.query('SELECT 1');
    const reg = await pool.query<{ tbl: string | null }>(
      "SELECT to_regclass('public.domains') AS tbl"
    );
    let domainCount: number | undefined;
    if (reg.rows[0]?.tbl) {
      const cnt = await pool.query<{ cnt: string | number }>('SELECT COUNT(*) AS cnt FROM domains');
      domainCount = Number(cnt.rows[0]?.cnt ?? 0);
    }
    return {
      ok: true,
      provider: 'supabase',
      latency_ms: Date.now() - started,
      domain_count: domainCount,
    };
  } catch (err) {
    return {
      ok: false,
      provider: 'supabase',
      latency_ms: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await pool.end().catch(() => {});
  }
}
