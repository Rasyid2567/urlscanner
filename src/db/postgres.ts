import pg from 'pg';
import {
  DEFAULT_BLACKLIST_DOMAINS,
  DEFAULT_KEYWORDS,
  DEFAULT_SETTINGS_RAW,
} from '../config.js';
import type {
  BlacklistRow,
  DomainItem,
  DomainRow,
  HealthStatus,
  JobItem,
  JobRow,
  KeywordRow,
  MatchedKeyword,
  OutboundLink,
  QueueCounts,
  RedirectHop,
  SettingsMap,
  SourceType,
  TriageStatus,
} from '../types.js';
import { maskDatabaseUrl } from './configStore.js';
import {
  mapRawSettings,
  rowToDomainItem,
  rowToJobItem,
  type DatabaseAdapter,
  type DatabaseDump,
  type ListDomainsParams,
  type MigrationResult,
} from './types.js';

const { Pool } = pg;

export interface PgQueryResult<R = Record<string, unknown>> {
  rows: R[];
  rowCount: number | null;
}

export interface PgPoolClientLike {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<PgQueryResult<R>>;
  release(): void;
}

export interface PgPoolLike {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<PgQueryResult<R>>;
  connect(): Promise<PgPoolClientLike>;
  end(): Promise<void>;
}

const PG_NOW_EXPR = "to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')";

function shouldUseSsl(connectionString: string): boolean {
  try {
    const parsed = new URL(connectionString);
    const sslmode = parsed.searchParams.get('sslmode')?.toLowerCase();
    if (sslmode === 'disable') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
      return false;
    }
    return true;
  } catch {
    return !/sslmode=disable/i.test(connectionString);
  }
}

export function createPgPool(connectionString: string, connectionTimeoutMillis = 10000): PgPoolLike {
  const useSsl = shouldUseSsl(connectionString);
  return new Pool({
    connectionString,
    connectionTimeoutMillis,
    max: 10,
    ssl: useSsl ? { rejectUnauthorized: false } : undefined,
  }) as unknown as PgPoolLike;
}

export class PostgresDatabase implements DatabaseAdapter {
  public readonly provider = 'supabase' as const;
  public readonly connectionString: string;
  public readonly pool: PgPoolLike;
  private initialized = false;

  get locationLabel(): string {
    return maskDatabaseUrl(this.connectionString);
  }

  constructor(connectionString: string, pool?: PgPoolLike) {
    this.connectionString = connectionString.trim();
    this.pool = pool ?? createPgPool(this.connectionString);
  }

  async init(): Promise<void> {
    if (this.initialized) return;

    await this.pool.query('SELECT 1');

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS domains (
        id SERIAL PRIMARY KEY,
        normalized_domain TEXT NOT NULL UNIQUE,
        original_url TEXT NOT NULL,
        final_url TEXT,
        redirect_chain_json TEXT NOT NULL DEFAULT '[]',
        outbound_links_json TEXT NOT NULL DEFAULT '[]',
        source_type TEXT NOT NULL,
        source_seed TEXT,
        parent_domain TEXT,
        pivot_depth INTEGER NOT NULL DEFAULT 0,
        health_status TEXT NOT NULL DEFAULT 'pending',
        triage_status TEXT NOT NULL DEFAULT 'new',
        http_status INTEGER,
        ip_address TEXT,
        page_title TEXT,
        meta_description TEXT,
        confidence_score INTEGER NOT NULL DEFAULT 0,
        matched_keywords_json TEXT NOT NULL DEFAULT '[]',
        detection_notes TEXT,
        trustpositif_blocked INTEGER NOT NULL DEFAULT 0,
        claimed_by TEXT,
        claimed_at TEXT,
        last_checked_at TEXT,
        created_at TEXT NOT NULL DEFAULT (${PG_NOW_EXPR}),
        updated_at TEXT NOT NULL DEFAULT (${PG_NOW_EXPR})
      )
    `);

    await this.pool.query('ALTER TABLE domains ADD COLUMN IF NOT EXISTS parent_domain TEXT');
    await this.pool.query(
      'ALTER TABLE domains ADD COLUMN IF NOT EXISTS pivot_depth INTEGER NOT NULL DEFAULT 0'
    );

    await this.pool.query(
      'CREATE INDEX IF NOT EXISTS idx_domains_queue ON domains(health_status, triage_status, confidence_score DESC)'
    );
    await this.pool.query('CREATE INDEX IF NOT EXISTS idx_domains_seed ON domains(source_seed)');

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        job_type TEXT NOT NULL,
        target TEXT,
        status TEXT NOT NULL DEFAULT 'running',
        total_items INTEGER NOT NULL DEFAULT 0,
        processed_items INTEGER NOT NULL DEFAULT 0,
        found_new INTEGER NOT NULL DEFAULT 0,
        skipped_duplicate INTEGER NOT NULL DEFAULT 0,
        log_json TEXT NOT NULL DEFAULT '[]',
        error_message TEXT,
        created_at TEXT NOT NULL DEFAULT (${PG_NOW_EXPR}),
        finished_at TEXT
      )
    `);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    `);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS keywords (
        id SERIAL PRIMARY KEY,
        term TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL DEFAULT 'judol',
        weight INTEGER NOT NULL DEFAULT 15,
        enabled INTEGER NOT NULL DEFAULT 1
      )
    `);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS blacklist_domains (
        id SERIAL PRIMARY KEY,
        domain TEXT NOT NULL UNIQUE,
        reason TEXT NOT NULL DEFAULT 'noise'
      )
    `);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS trustpositif_blocklist (
        domain TEXT PRIMARY KEY
      )
    `);

    await this.seedDefaults();
    this.initialized = true;
  }

  private async seedDefaults(): Promise<void> {
    const settingEntries = Object.entries(DEFAULT_SETTINGS_RAW);
    if (settingEntries.length > 0) {
      await this.pool.query(
        'INSERT INTO settings (key, value) SELECT * FROM UNNEST($1::text[], $2::text[]) ON CONFLICT (key) DO NOTHING',
        [settingEntries.map(([k]) => k), settingEntries.map(([, v]) => v)]
      );
    }

    const kwRes = await this.pool.query<{ cnt: string | number }>(
      'SELECT COUNT(*) AS cnt FROM keywords'
    );
    if (Number(kwRes.rows[0]?.cnt ?? 0) === 0 && DEFAULT_KEYWORDS.length > 0) {
      await this.pool.query(
        'INSERT INTO keywords (term, category, weight, enabled) SELECT t, c, w, 1 FROM UNNEST($1::text[], $2::text[], $3::int[]) AS x(t, c, w) ON CONFLICT (term) DO NOTHING',
        [
          DEFAULT_KEYWORDS.map((k) => k.term),
          DEFAULT_KEYWORDS.map((k) => k.category),
          DEFAULT_KEYWORDS.map((k) => k.weight),
        ]
      );
    }

    const blRes = await this.pool.query<{ cnt: string | number }>(
      'SELECT COUNT(*) AS cnt FROM blacklist_domains'
    );
    if (Number(blRes.rows[0]?.cnt ?? 0) === 0 && DEFAULT_BLACKLIST_DOMAINS.length > 0) {
      await this.pool.query(
        'INSERT INTO blacklist_domains (domain, reason) SELECT * FROM UNNEST($1::text[], $2::text[]) ON CONFLICT (domain) DO NOTHING',
        [
          DEFAULT_BLACKLIST_DOMAINS.map((b) => b.domain),
          DEFAULT_BLACKLIST_DOMAINS.map((b) => b.reason),
        ]
      );
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  // ---- Domains ----

  async insertDomainIgnore(input: {
    normalized_domain: string;
    original_url: string;
    source_type: SourceType;
    source_seed?: string | null;
    parent_domain?: string | null;
    pivot_depth?: number;
    health_status?: HealthStatus;
  }): Promise<{ inserted: boolean; id: number | null }> {
    const res = await this.pool.query<{ id: number | string }>(
      `
        INSERT INTO domains (
          normalized_domain, original_url, source_type, source_seed, parent_domain, pivot_depth, health_status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (normalized_domain) DO NOTHING
        RETURNING id
      `,
      [
        input.normalized_domain,
        input.original_url,
        input.source_type,
        input.source_seed ?? null,
        input.parent_domain ?? null,
        input.pivot_depth ?? 0,
        input.health_status ?? 'pending',
      ]
    );

    if (res.rows[0]) {
      return { inserted: true, id: Number(res.rows[0].id) };
    }
    return { inserted: false, id: null };
  }

  async getDomainById(id: number): Promise<DomainItem | null> {
    const res = await this.pool.query<DomainRow>('SELECT * FROM domains WHERE id = $1', [id]);
    return res.rows[0] ? rowToDomainItem(res.rows[0]) : null;
  }

  async getDomainByNormalized(domain: string): Promise<DomainItem | null> {
    const res = await this.pool.query<DomainRow>(
      'SELECT * FROM domains WHERE normalized_domain = $1',
      [domain.toLowerCase()]
    );
    return res.rows[0] ? rowToDomainItem(res.rows[0]) : null;
  }

  async getDomainsByIds(ids: number[]): Promise<DomainItem[]> {
    if (ids.length === 0) return [];
    const res = await this.pool.query<DomainRow>('SELECT * FROM domains WHERE id = ANY($1::int[])', [
      ids,
    ]);
    return res.rows.map(rowToDomainItem);
  }

  async getPendingDomains(limit = 500): Promise<DomainItem[]> {
    const res = await this.pool.query<DomainRow>(
      "SELECT * FROM domains WHERE health_status IN ('pending', 'checking') LIMIT $1",
      [limit]
    );
    return res.rows.map(rowToDomainItem);
  }

  async listDomains(params: ListDomainsParams = {}): Promise<{
    items: DomainItem[];
    total: number;
    counts: QueueCounts;
  }> {
    const where: string[] = [];
    const args: Array<string | number> = [];

    const pushArg = (val: string | number): string => {
      args.push(val);
      return `$${args.length}`;
    };

    const view = params.view ?? 'queue';
    if (view === 'queue') {
      where.push("health_status = 'alive'");
    } else if (view === 'manual') {
      where.push("health_status = 'cf_challenge'");
    } else if (view === 'archive') {
      where.push(
        "health_status IN ('cf_challenge', 'dead', 'parked', 'blocked_isp', 'blocked_trustpositif', 'pending', 'checking')"
      );
    }

    if (params.health_status) {
      if (params.health_status === 'blocked_any') {
        where.push("health_status IN ('blocked_isp', 'blocked_trustpositif')");
      } else {
        where.push(`health_status = ${pushArg(params.health_status)}`);
      }
    }

    if (params.triage_status) {
      where.push(`triage_status = ${pushArg(params.triage_status)}`);
    }

    if (typeof params.min_score === 'number' && params.min_score > 0) {
      where.push(`confidence_score >= ${pushArg(params.min_score)}`);
    }

    if (params.search && params.search.trim().length > 0) {
      const p = pushArg(`%${params.search.trim().toLowerCase()}%`);
      where.push(
        `(LOWER(normalized_domain) LIKE ${p} OR LOWER(COALESCE(page_title, '')) LIKE ${p} OR LOWER(COALESCE(source_seed, '')) LIKE ${p})`
      );
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    let orderSql = 'ORDER BY confidence_score DESC, id DESC';
    if (params.sort === 'newest') {
      orderSql = 'ORDER BY id DESC';
    } else if (params.sort === 'domain_asc') {
      orderSql = 'ORDER BY normalized_domain ASC';
    }

    const totalRes = await this.pool.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM domains ${whereSql}`,
      args
    );
    const total = Number(totalRes.rows[0]?.cnt ?? 0);

    let rowsRes: PgQueryResult<DomainRow>;
    if (params.all) {
      rowsRes = await this.pool.query<DomainRow>(
        `SELECT * FROM domains ${whereSql} ${orderSql}`,
        args
      );
    } else {
      const limit = Math.min(Math.max(params.limit ?? 100, 1), 1000);
      const offset = Math.max(params.offset ?? 0, 0);
      const limitPh = `$${args.length + 1}`;
      const offsetPh = `$${args.length + 2}`;
      rowsRes = await this.pool.query<DomainRow>(
        `SELECT * FROM domains ${whereSql} ${orderSql} LIMIT ${limitPh} OFFSET ${offsetPh}`,
        [...args, limit, offset]
      );
    }

    return {
      items: rowsRes.rows.map(rowToDomainItem),
      total,
      counts: await this.getQueueCounts(),
    };
  }

  async getQueueCounts(): Promise<QueueCounts> {
    const res = await this.pool.query<Record<string, string | number | null>>(`
      SELECT
        SUM(CASE WHEN health_status = 'alive' THEN 1 ELSE 0 END) AS queue_total,
        SUM(CASE WHEN health_status = 'alive' AND triage_status = 'new' THEN 1 ELSE 0 END) AS new_count,
        SUM(CASE WHEN health_status = 'alive' AND triage_status = 'claimed' THEN 1 ELSE 0 END) AS claimed_count,
        SUM(CASE WHEN health_status = 'alive' AND triage_status = 'submitted' THEN 1 ELSE 0 END) AS submitted_count,
        SUM(CASE WHEN health_status = 'alive' AND triage_status = 'valid' THEN 1 ELSE 0 END) AS valid_count,
        SUM(CASE WHEN health_status = 'alive' AND triage_status = 'duplicate' THEN 1 ELSE 0 END) AS duplicate_count,
        SUM(CASE WHEN health_status = 'alive' AND triage_status = 'rejected' THEN 1 ELSE 0 END) AS rejected_count,
        SUM(CASE WHEN health_status IN ('pending', 'checking') THEN 1 ELSE 0 END) AS pending_count,
        SUM(CASE WHEN health_status = 'cf_challenge' THEN 1 ELSE 0 END) AS manual_count,
        SUM(CASE WHEN health_status IN ('blocked_isp', 'blocked_trustpositif') THEN 1 ELSE 0 END) AS blocked_count,
        SUM(CASE WHEN health_status = 'parked' THEN 1 ELSE 0 END) AS parked_count,
        SUM(CASE WHEN health_status = 'dead' THEN 1 ELSE 0 END) AS dead_count
      FROM domains
    `);
    const row = res.rows[0] ?? {};
    return {
      queue_total: Number(row.queue_total ?? 0),
      new_count: Number(row.new_count ?? 0),
      claimed_count: Number(row.claimed_count ?? 0),
      submitted_count: Number(row.submitted_count ?? 0),
      valid_count: Number(row.valid_count ?? 0),
      duplicate_count: Number(row.duplicate_count ?? 0),
      rejected_count: Number(row.rejected_count ?? 0),
      pending_count: Number(row.pending_count ?? 0),
      manual_count: Number(row.manual_count ?? 0),
      blocked_count: Number(row.blocked_count ?? 0),
      parked_count: Number(row.parked_count ?? 0),
      dead_count: Number(row.dead_count ?? 0),
    };
  }

  async markDomainChecking(id: number): Promise<void> {
    await this.pool.query(
      `UPDATE domains SET health_status = 'checking', updated_at = ${PG_NOW_EXPR} WHERE id = $1`,
      [id]
    );
  }

  async updateDomainValidation(
    id: number,
    data: {
      health_status: HealthStatus;
      final_url: string | null;
      redirect_chain: RedirectHop[];
      outbound_links: OutboundLink[];
      http_status: number | null;
      ip_address: string | null;
      page_title: string | null;
      meta_description: string | null;
      confidence_score: number;
      matched_keywords: MatchedKeyword[];
      detection_notes: string | null;
      trustpositif_blocked: boolean;
    }
  ): Promise<DomainItem | null> {
    await this.pool.query(
      `
        UPDATE domains SET
          health_status = $1,
          final_url = $2,
          redirect_chain_json = $3,
          outbound_links_json = $4,
          http_status = $5,
          ip_address = $6,
          page_title = $7,
          meta_description = $8,
          confidence_score = $9,
          matched_keywords_json = $10,
          detection_notes = $11,
          trustpositif_blocked = $12,
          last_checked_at = ${PG_NOW_EXPR},
          updated_at = ${PG_NOW_EXPR}
        WHERE id = $13
      `,
      [
        data.health_status,
        data.final_url,
        JSON.stringify(data.redirect_chain),
        JSON.stringify(data.outbound_links),
        data.http_status,
        data.ip_address,
        data.page_title,
        data.meta_description,
        data.confidence_score,
        JSON.stringify(data.matched_keywords),
        data.detection_notes,
        data.trustpositif_blocked ? 1 : 0,
        id,
      ]
    );
    return this.getDomainById(id);
  }

  async claimDomain(id: number, claimerName: string): Promise<DomainItem | null> {
    await this.pool.query(
      `
        UPDATE domains SET
          triage_status = CASE WHEN triage_status = 'new' THEN 'claimed' ELSE triage_status END,
          claimed_by = COALESCE(claimed_by, $1),
          claimed_at = COALESCE(claimed_at, ${PG_NOW_EXPR}),
          updated_at = ${PG_NOW_EXPR}
        WHERE id = $2
      `,
      [claimerName || 'me', id]
    );
    return this.getDomainById(id);
  }

  async updateDomainTriage(
    id: number,
    patch: { triage_status?: TriageStatus; health_status?: HealthStatus; detection_notes?: string | null }
  ): Promise<DomainItem | null> {
    const current = await this.getDomainById(id);
    if (!current) return null;

    const nextTriage = patch.triage_status ?? current.triage_status;
    const nextHealth = patch.health_status ?? current.health_status;
    const nextNotes =
      patch.detection_notes !== undefined ? patch.detection_notes : current.detection_notes;

    if (nextTriage === 'claimed' && !current.claimed_at) {
      const claimer = (await this.getSettings()).claimer_name || 'me';
      await this.pool.query(
        `
          UPDATE domains SET
            triage_status = $1,
            health_status = $2,
            detection_notes = $3,
            updated_at = ${PG_NOW_EXPR},
            claimed_by = $4,
            claimed_at = ${PG_NOW_EXPR}
          WHERE id = $5
        `,
        [nextTriage, nextHealth, nextNotes, claimer, id]
      );
    } else {
      await this.pool.query(
        `
          UPDATE domains SET
            triage_status = $1,
            health_status = $2,
            detection_notes = $3,
            updated_at = ${PG_NOW_EXPR}
          WHERE id = $4
        `,
        [nextTriage, nextHealth, nextNotes, id]
      );
    }

    return this.getDomainById(id);
  }

  async bulkUpdateTriage(ids: number[], triageStatus: TriageStatus): Promise<number> {
    if (ids.length === 0) return 0;
    const res = await this.pool.query(
      `UPDATE domains SET triage_status = $1, updated_at = ${PG_NOW_EXPR} WHERE id = ANY($2::int[])`,
      [triageStatus, ids]
    );
    return Number(res.rowCount ?? 0);
  }

  async deleteDomain(id: number): Promise<boolean> {
    const res = await this.pool.query('DELETE FROM domains WHERE id = $1', [id]);
    return Number(res.rowCount ?? 0) > 0;
  }

  // ---- Jobs ----

  async createJob(
    id: string,
    jobType: JobRow['job_type'],
    target: string | null,
    totalItems = 0
  ): Promise<JobItem> {
    await this.pool.query(
      `INSERT INTO jobs (id, job_type, target, status, total_items) VALUES ($1, $2, $3, 'running', $4)`,
      [id, jobType, target, totalItems]
    );
    return (await this.getJob(id))!;
  }

  async updateJob(
    id: string,
    patch: {
      status?: 'running' | 'completed' | 'failed' | 'cancelled';
      total_items?: number;
      processed_items?: number;
      found_new?: number;
      skipped_duplicate?: number;
      error_message?: string | null;
      finished?: boolean;
    }
  ): Promise<JobItem | null> {
    const cur = await this.getJob(id);
    if (!cur) return null;

    await this.pool.query(
      `
        UPDATE jobs SET
          status = $1,
          total_items = $2,
          processed_items = $3,
          found_new = $4,
          skipped_duplicate = $5,
          error_message = $6,
          finished_at = CASE WHEN $7 = 1 THEN (${PG_NOW_EXPR}) ELSE finished_at END
        WHERE id = $8
      `,
      [
        patch.status ?? cur.status,
        patch.total_items ?? cur.total_items,
        patch.processed_items ?? cur.processed_items,
        patch.found_new ?? cur.found_new,
        patch.skipped_duplicate ?? cur.skipped_duplicate,
        patch.error_message !== undefined ? patch.error_message : cur.error_message,
        patch.finished ? 1 : 0,
        id,
      ]
    );

    return this.getJob(id);
  }

  async appendJobLog(id: string, message: string): Promise<JobItem | null> {
    const cur = await this.getJob(id);
    if (!cur) return null;
    const logs = [...cur.logs, `[${new Date().toISOString().slice(11, 19)}] ${message}`].slice(-300);
    await this.pool.query('UPDATE jobs SET log_json = $1 WHERE id = $2', [
      JSON.stringify(logs),
      id,
    ]);
    return this.getJob(id);
  }

  async getJob(id: string): Promise<JobItem | null> {
    const res = await this.pool.query<JobRow>('SELECT * FROM jobs WHERE id = $1', [id]);
    return res.rows[0] ? rowToJobItem(res.rows[0]) : null;
  }

  async listJobs(limit = 25): Promise<JobItem[]> {
    const res = await this.pool.query<JobRow>(
      'SELECT * FROM jobs ORDER BY created_at DESC, id DESC LIMIT $1',
      [limit]
    );
    return res.rows.map(rowToJobItem);
  }

  // ---- Settings / Keywords / Blacklist / TrustPositif ----

  async getSettings(): Promise<SettingsMap> {
    const res = await this.pool.query<{ key: string; value: string }>(
      'SELECT key, value FROM settings'
    );
    return mapRawSettings(res.rows);
  }

  async setSettings(partial: Partial<SettingsMap>): Promise<SettingsMap> {
    const entries = Object.entries(partial).filter(([, v]) => v !== undefined);
    if (entries.length > 0) {
      await this.pool.query(
        'INSERT INTO settings (key, value) SELECT * FROM UNNEST($1::text[], $2::text[]) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
        [entries.map(([k]) => k), entries.map(([, v]) => String(v))]
      );
    }
    return this.getSettings();
  }

  async listKeywords(onlyEnabled = false): Promise<KeywordRow[]> {
    const sql = onlyEnabled
      ? 'SELECT * FROM keywords WHERE enabled = 1 ORDER BY weight DESC, term ASC'
      : 'SELECT * FROM keywords ORDER BY weight DESC, term ASC';
    const res = await this.pool.query<KeywordRow>(sql);
    return res.rows.map((r) => ({
      ...r,
      id: Number(r.id),
      weight: Number(r.weight),
      enabled: Number(r.enabled),
    }));
  }

  async addKeyword(term: string, category: string, weight: number): Promise<KeywordRow> {
    const clean = term.trim().toLowerCase();
    const res = await this.pool.query<KeywordRow>(
      'INSERT INTO keywords (term, category, weight, enabled) VALUES ($1, $2, $3, 1) RETURNING *',
      [clean, category || 'judol', Math.min(Math.max(weight, 1), 100)]
    );
    const r = res.rows[0]!;
    return { ...r, id: Number(r.id), weight: Number(r.weight), enabled: Number(r.enabled) };
  }

  async updateKeyword(
    id: number,
    patch: { term?: string; category?: string; weight?: number; enabled?: boolean }
  ): Promise<KeywordRow | null> {
    const curRes = await this.pool.query<KeywordRow>('SELECT * FROM keywords WHERE id = $1', [id]);
    const cur = curRes.rows[0];
    if (!cur) return null;

    const updated = await this.pool.query<KeywordRow>(
      'UPDATE keywords SET term = $1, category = $2, weight = $3, enabled = $4 WHERE id = $5 RETURNING *',
      [
        patch.term !== undefined ? patch.term.trim().toLowerCase() : cur.term,
        patch.category !== undefined ? patch.category : cur.category,
        patch.weight !== undefined ? Math.min(Math.max(patch.weight, 1), 100) : Number(cur.weight),
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : Number(cur.enabled),
        id,
      ]
    );
    const r = updated.rows[0]!;
    return { ...r, id: Number(r.id), weight: Number(r.weight), enabled: Number(r.enabled) };
  }

  async deleteKeyword(id: number): Promise<boolean> {
    const res = await this.pool.query('DELETE FROM keywords WHERE id = $1', [id]);
    return Number(res.rowCount ?? 0) > 0;
  }

  async listBlacklist(): Promise<BlacklistRow[]> {
    const res = await this.pool.query<BlacklistRow>(
      'SELECT * FROM blacklist_domains ORDER BY domain ASC'
    );
    return res.rows.map((r) => ({ ...r, id: Number(r.id) }));
  }

  async getBlacklistSet(): Promise<Set<string>> {
    const res = await this.pool.query<{ domain: string }>('SELECT domain FROM blacklist_domains');
    return new Set(res.rows.map((r) => r.domain.toLowerCase()));
  }

  async addBlacklist(domain: string, reason = 'custom'): Promise<BlacklistRow> {
    const clean = domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    await this.pool.query(
      'INSERT INTO blacklist_domains (domain, reason) VALUES ($1, $2) ON CONFLICT (domain) DO NOTHING',
      [clean, reason]
    );
    const res = await this.pool.query<BlacklistRow>(
      'SELECT * FROM blacklist_domains WHERE domain = $1',
      [clean]
    );
    const r = res.rows[0]!;
    return { ...r, id: Number(r.id) };
  }

  async deleteBlacklist(id: number): Promise<boolean> {
    const res = await this.pool.query('DELETE FROM blacklist_domains WHERE id = $1', [id]);
    return Number(res.rowCount ?? 0) > 0;
  }

  async replaceTrustPositifBlocklist(domains: string[]): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM trustpositif_blocklist');
      const chunkSize = 5000;
      for (let i = 0; i < domains.length; i += chunkSize) {
        const chunk = domains.slice(i, i + chunkSize);
        if (chunk.length > 0) {
          await client.query(
            'INSERT INTO trustpositif_blocklist (domain) SELECT * FROM UNNEST($1::text[]) ON CONFLICT (domain) DO NOTHING',
            [chunk]
          );
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    return this.getTrustPositifCount();
  }

  async getTrustPositifCount(): Promise<number> {
    const res = await this.pool.query<{ cnt: string | number }>(
      'SELECT COUNT(*) AS cnt FROM trustpositif_blocklist'
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async loadTrustPositifSet(): Promise<Set<string>> {
    const res = await this.pool.query<{ domain: string }>(
      'SELECT domain FROM trustpositif_blocklist'
    );
    return new Set(res.rows.map((r) => r.domain));
  }

  // ---- Migration ----

  async exportAllForMigration(): Promise<DatabaseDump> {
    const domainsRes = await this.pool.query<DomainRow>('SELECT * FROM domains ORDER BY id ASC');
    const jobsRes = await this.pool.query<JobRow>('SELECT * FROM jobs ORDER BY created_at ASC');
    const settingsRes = await this.pool.query<{ key: string; value: string }>(
      'SELECT key, value FROM settings'
    );
    const keywordsRes = await this.pool.query<KeywordRow>('SELECT * FROM keywords ORDER BY id ASC');
    const blacklistRes = await this.pool.query<BlacklistRow>(
      'SELECT * FROM blacklist_domains ORDER BY id ASC'
    );
    const tpRes = await this.pool.query<{ domain: string }>(
      'SELECT domain FROM trustpositif_blocklist'
    );

    const settings: Record<string, string> = {};
    for (const r of settingsRes.rows) {
      settings[r.key] = r.value;
    }

    return {
      domains: domainsRes.rows,
      jobs: jobsRes.rows,
      settings,
      keywords: keywordsRes.rows,
      blacklist: blacklistRes.rows,
      trustpositif: tpRes.rows.map((r) => r.domain),
    };
  }

  async importFromMigration(dump: DatabaseDump): Promise<Omit<MigrationResult, 'direction'>> {
    let domainsInserted = 0;
    let jobsInserted = 0;
    let keywordsInserted = 0;
    let blacklistInserted = 0;
    let trustpositifInserted = 0;

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      for (const d of dump.domains) {
        const res = await client.query(
          `
            INSERT INTO domains (
              normalized_domain, original_url, final_url, redirect_chain_json, outbound_links_json,
              source_type, source_seed, parent_domain, pivot_depth, health_status, triage_status,
              http_status, ip_address, page_title, meta_description, confidence_score,
              matched_keywords_json, detection_notes, trustpositif_blocked, claimed_by, claimed_at,
              last_checked_at, created_at, updated_at
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
              $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24
            )
            ON CONFLICT (normalized_domain) DO NOTHING
          `,
          [
            d.normalized_domain,
            d.original_url,
            d.final_url,
            d.redirect_chain_json,
            d.outbound_links_json,
            d.source_type,
            d.source_seed,
            d.parent_domain ?? null,
            Number(d.pivot_depth ?? 0),
            d.health_status,
            d.triage_status,
            d.http_status === null || d.http_status === undefined ? null : Number(d.http_status),
            d.ip_address,
            d.page_title,
            d.meta_description,
            Number(d.confidence_score ?? 0),
            d.matched_keywords_json,
            d.detection_notes,
            Number(d.trustpositif_blocked ?? 0),
            d.claimed_by,
            d.claimed_at,
            d.last_checked_at,
            d.created_at,
            d.updated_at,
          ]
        );
        domainsInserted += Number(res.rowCount ?? 0);
      }

      for (const j of dump.jobs) {
        const res = await client.query(
          `
            INSERT INTO jobs (
              id, job_type, target, status, total_items, processed_items, found_new,
              skipped_duplicate, log_json, error_message, created_at, finished_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
            ON CONFLICT (id) DO NOTHING
          `,
          [
            j.id,
            j.job_type,
            j.target,
            j.status,
            Number(j.total_items ?? 0),
            Number(j.processed_items ?? 0),
            Number(j.found_new ?? 0),
            Number(j.skipped_duplicate ?? 0),
            j.log_json,
            j.error_message,
            j.created_at,
            j.finished_at,
          ]
        );
        jobsInserted += Number(res.rowCount ?? 0);
      }

      if (dump.keywords.length > 0) {
        const res = await client.query(
          'INSERT INTO keywords (term, category, weight, enabled) SELECT * FROM UNNEST($1::text[], $2::text[], $3::int[], $4::int[]) ON CONFLICT (term) DO NOTHING',
          [
            dump.keywords.map((k) => k.term),
            dump.keywords.map((k) => k.category),
            dump.keywords.map((k) => Number(k.weight)),
            dump.keywords.map((k) => Number(k.enabled)),
          ]
        );
        keywordsInserted += Number(res.rowCount ?? 0);
      }

      if (dump.blacklist.length > 0) {
        const res = await client.query(
          'INSERT INTO blacklist_domains (domain, reason) SELECT * FROM UNNEST($1::text[], $2::text[]) ON CONFLICT (domain) DO NOTHING',
          [dump.blacklist.map((b) => b.domain), dump.blacklist.map((b) => b.reason)]
        );
        blacklistInserted += Number(res.rowCount ?? 0);
      }

      const chunkSize = 5000;
      for (let i = 0; i < dump.trustpositif.length; i += chunkSize) {
        const chunk = dump.trustpositif.slice(i, i + chunkSize);
        if (chunk.length > 0) {
          const res = await client.query(
            'INSERT INTO trustpositif_blocklist (domain) SELECT * FROM UNNEST($1::text[]) ON CONFLICT (domain) DO NOTHING',
            [chunk]
          );
          trustpositifInserted += Number(res.rowCount ?? 0);
        }
      }

      const existingRes = await client.query<{ key: string; value: string }>(
        'SELECT key, value FROM settings'
      );
      const existingSettings = new Map(existingRes.rows.map((r) => [r.key, r.value]));
      for (const [k, v] of Object.entries(dump.settings)) {
        const curVal = existingSettings.get(k);
        if (k === 'urlscan_api_key' && !v && curVal) continue;
        if (curVal === undefined || curVal === DEFAULT_SETTINGS_RAW[k] || curVal === '') {
          await client.query(
            'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
            [k, v]
          );
        }
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    return {
      domains: {
        inserted: domainsInserted,
        skipped: dump.domains.length - domainsInserted,
      },
      jobs: {
        inserted: jobsInserted,
        skipped: dump.jobs.length - jobsInserted,
      },
      keywords: {
        inserted: keywordsInserted,
        skipped: dump.keywords.length - keywordsInserted,
      },
      blacklist: {
        inserted: blacklistInserted,
        skipped: dump.blacklist.length - blacklistInserted,
      },
      trustpositif: {
        inserted: trustpositifInserted,
        skipped: dump.trustpositif.length - trustpositifInserted,
      },
      settings_synced: Object.keys(dump.settings).length > 0,
    };
  }
}
