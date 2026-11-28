import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isValidPostgresUri,
  loadDatabaseConfig,
  maskDatabaseUrl,
  PostgresDatabase,
  saveDatabaseConfig,
  SqliteDatabase,
} from '../src/db.js';
import type { PgPoolClientLike, PgPoolLike, PgQueryResult } from '../src/db/postgres.js';

function createMockPgPool() {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  let inTxn = false;

  const handleQuery = async <R = Record<string, unknown>>(
    sql: string,
    values?: unknown[]
  ): Promise<PgQueryResult<R>> => {
    calls.push({ sql: sql.trim(), values });
    const norm = sql.trim().toLowerCase();

    if (norm === 'begin' || norm === 'commit' || norm === 'rollback') {
      inTxn = norm === 'begin';
      return { rows: [], rowCount: 0 };
    }
    if (norm.includes('select count(*) as cnt from keywords')) {
      return { rows: [{ cnt: '0' } as unknown as R], rowCount: 1 };
    }
    if (norm.includes('select count(*) as cnt from blacklist_domains')) {
      return { rows: [{ cnt: '0' } as unknown as R], rowCount: 1 };
    }
    if (norm.includes('select count(*) as cnt from trustpositif_blocklist')) {
      return { rows: [{ cnt: '6000' } as unknown as R], rowCount: 1 };
    }
    if (norm.includes('from domains') && norm.includes('queue_total')) {
      return {
        rows: [
          {
            queue_total: '42',
            new_count: '10',
            claimed_count: '5',
            submitted_count: '2',
            valid_count: '20',
            duplicate_count: '3',
            rejected_count: '2',
            pending_count: '4',
            manual_count: '1',
            blocked_count: '7',
            parked_count: '0',
            dead_count: '6',
          } as unknown as R,
        ],
        rowCount: 1,
      };
    }
    if (norm.startsWith('insert into domains') && norm.includes('returning id')) {
      return { rows: [{ id: 101 } as unknown as R], rowCount: 1 };
    }
    if (norm.includes('insert into trustpositif_blocklist')) {
      const arr = Array.isArray(values?.[0]) ? values[0] : [];
      return { rows: [], rowCount: arr.length };
    }
    if (norm.startsWith('select key, value from settings')) {
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 1 };
  };

  const client: PgPoolClientLike = {
    query: handleQuery,
    release: () => {},
  };

  const pool: PgPoolLike = {
    query: handleQuery,
    connect: async () => client,
    end: async () => {},
  };

  return { pool, calls, isTxnOpen: () => inTxn };
}

describe('database config, sqlite migration, and postgres adapter', () => {
  it('loads/saves config.json, respects env overrides, and masks Postgres passwords', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'urlscanner-cfg-'));
    try {
      const defaults = loadDatabaseConfig(tmpDir, {});
      expect(defaults).toEqual({ provider: 'sqlite', supabase_url: '' });

      const sampleUri = 'postgresql://postgres.ref:supersecretpass@aws-0-ap.pooler.supabase.com:5432/postgres';
      saveDatabaseConfig(tmpDir, { provider: 'supabase', supabase_url: sampleUri });

      const loaded = loadDatabaseConfig(tmpDir, {});
      expect(loaded.provider).toBe('supabase');
      expect(loaded.supabase_url).toBe(sampleUri);

      const overridden = loadDatabaseConfig(tmpDir, {
        URLSCANNER_DB_PROVIDER: 'sqlite',
        URLSCANNER_DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      });
      expect(overridden.provider).toBe('sqlite');
      expect(overridden.supabase_url).toBe('postgresql://u:p@localhost:5432/db');

      const masked = maskDatabaseUrl(sampleUri);
      expect(masked).not.toContain('supersecretpass');
      expect(masked).toContain('****');

      expect(isValidPostgresUri(sampleUri)).toBe(true);
      expect(isValidPostgresUri('https://example.com')).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('safely merges data between databases without deleting or overwriting existing records', async () => {
    const src = new SqliteDatabase(':memory:');
    const dst = new SqliteDatabase(':memory:');

    const d1 = await src.insertDomainIgnore({
      normalized_domain: 'root88.com',
      original_url: 'https://root88.com/',
      source_type: 'pivot_outbound',
      source_seed: 'seed.com',
      parent_domain: 'bridge.pages.dev',
      pivot_depth: 2,
    });
    await src.updateDomainValidation(d1.id!, {
      health_status: 'alive',
      final_url: 'https://root88.com/',
      redirect_chain: [],
      outbound_links: [],
      http_status: 200,
      ip_address: '103.55.10.10',
      page_title: 'ROOT88',
      meta_description: null,
      confidence_score: 92,
      matched_keywords: [{ keyword: 'slot gacor', weight: 40, location: 'title' }],
      detection_notes: null,
      trustpositif_blocked: false,
    });
    await src.insertDomainIgnore({
      normalized_domain: 'shared.com',
      original_url: 'https://shared.com/from-src',
      source_type: 'bulk_import',
    });
    await src.createJob('job-1', 'pivot', 'seed.com', 2);
    await src.addKeyword('gacor test migrasi', 'slot', 35);
    await src.addBlacklist('noise-mig.com', 'test');
    await src.replaceTrustPositifBlocklist(['blocked1.com', 'blocked2.com']);
    await src.setSettings({ claimer_name: 'alice', urlscan_api_key: '' });

    // Pre-existing records in destination that must be preserved
    await dst.insertDomainIgnore({
      normalized_domain: 'shared.com',
      original_url: 'https://shared.com/existing-dst',
      source_type: 'manual',
    });
    await dst.insertDomainIgnore({
      normalized_domain: 'dst-only.com',
      original_url: 'https://dst-only.com/',
      source_type: 'manual',
    });
    await dst.setSettings({ urlscan_api_key: 'existing-secret-key' });

    const dump = await src.exportAllForMigration();
    const result = await dst.importFromMigration(dump);

    expect(result.domains).toEqual({ inserted: 1, skipped: 1 });
    expect(result.jobs).toEqual({ inserted: 1, skipped: 0 });
    expect(result.keywords.inserted).toBe(1);
    expect(result.blacklist.inserted).toBe(1);
    expect(result.trustpositif).toEqual({ inserted: 2, skipped: 0 });

    const migratedRoot = await dst.getDomainByNormalized('root88.com');
    expect(migratedRoot?.parent_domain).toBe('bridge.pages.dev');
    expect(migratedRoot?.pivot_depth).toBe(2);
    expect(migratedRoot?.confidence_score).toBe(92);

    // Existing row and key must not be overwritten
    const preservedShared = await dst.getDomainByNormalized('shared.com');
    expect(preservedShared?.original_url).toBe('https://shared.com/existing-dst');
    expect(await dst.getDomainByNormalized('dst-only.com')).not.toBeNull();
    expect((await dst.getSettings()).urlscan_api_key).toBe('existing-secret-key');

    await src.close();
    await dst.close();
  });

  it('coerces Postgres string aggregates and chunks UNNEST trustpositif sync', async () => {
    const { pool, calls } = createMockPgPool();
    const pgDb = new PostgresDatabase(
      'postgresql://postgres:pw@db.example.supabase.co:5432/postgres',
      pool
    );

    await pgDb.init();
    expect(calls.some((c) => c.sql.includes('CREATE TABLE IF NOT EXISTS domains'))).toBe(true);
    expect(calls.some((c) => c.sql.includes('ALTER TABLE domains ADD COLUMN IF NOT EXISTS pivot_depth'))).toBe(true);

    const counts = await pgDb.getQueueCounts();
    expect(counts.queue_total).toBe(42);
    expect(typeof counts.queue_total).toBe('number');
    expect(counts.valid_count).toBe(20);

    const ins = await pgDb.insertDomainIgnore({
      normalized_domain: 'pg88.com',
      original_url: 'https://pg88.com/',
      source_type: 'manual',
      parent_domain: 'seed.com',
      pivot_depth: 1,
    });
    expect(ins).toEqual({ inserted: true, id: 101 });

    // 6,000 domains should split into 2 UNNEST batches (5,000 + 1,000)
    const blocklist = Array.from({ length: 6000 }, (_, i) => `blk-${i}.com`);
    const tpCount = await pgDb.replaceTrustPositifBlocklist(blocklist);
    expect(tpCount).toBe(6000);
    const tpInserts = calls.filter((c) => c.sql.includes('INSERT INTO trustpositif_blocklist'));
    expect(tpInserts).toHaveLength(2);

    await pgDb.close();
  });
});
