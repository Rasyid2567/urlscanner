import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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
import {
  mapRawSettings,
  rowToDomainItem,
  rowToJobItem,
  type DatabaseAdapter,
  type DatabaseDump,
  type ListDomainsParams,
  type MigrationResult,
} from './types.js';

export { rowToDomainItem, rowToJobItem };

export class SqliteDatabase implements DatabaseAdapter {
  public readonly provider = 'sqlite' as const;
  public readonly db: DatabaseSync;
  public readonly dbPath: string;
  private initialized = false;

  get locationLabel(): string {
    return this.dbPath;
  }

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initSync();
  }

  async init(): Promise<void> {
    if (!this.initialized) {
      this.initSync();
    }
  }

  private initSync(): void {
    if (this.initialized) return;
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS domains (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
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
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_domains_queue
        ON domains(health_status, triage_status, confidence_score DESC);
      CREATE INDEX IF NOT EXISTS idx_domains_seed
        ON domains(source_seed);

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
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        finished_at TEXT
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS keywords (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        term TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL DEFAULT 'judol',
        weight INTEGER NOT NULL DEFAULT 15,
        enabled INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS blacklist_domains (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        domain TEXT NOT NULL UNIQUE,
        reason TEXT NOT NULL DEFAULT 'noise'
      );

      CREATE TABLE IF NOT EXISTS trustpositif_blocklist (
        domain TEXT PRIMARY KEY
      );
    `);

    this.migrateSchema();
    this.seedDefaults();
    this.initialized = true;
  }

  private migrateSchema(): void {
    const cols = this.db.prepare('PRAGMA table_info(domains)').all() as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    if (!names.has('parent_domain')) {
      this.db.exec('ALTER TABLE domains ADD COLUMN parent_domain TEXT');
    }
    if (!names.has('pivot_depth')) {
      this.db.exec('ALTER TABLE domains ADD COLUMN pivot_depth INTEGER NOT NULL DEFAULT 0');
    }
  }

  private seedDefaults(): void {
    const insertSetting = this.db.prepare(
      'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
    );
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS_RAW)) {
      insertSetting.run(k, v);
    }

    const kwCount = (
      this.db.prepare('SELECT COUNT(*) AS cnt FROM keywords').get() as { cnt: number }
    ).cnt;
    if (kwCount === 0) {
      const insertKw = this.db.prepare(
        'INSERT OR IGNORE INTO keywords (term, category, weight, enabled) VALUES (?, ?, ?, 1)'
      );
      for (const kw of DEFAULT_KEYWORDS) {
        insertKw.run(kw.term, kw.category, kw.weight);
      }
    }

    const blCount = (
      this.db.prepare('SELECT COUNT(*) AS cnt FROM blacklist_domains').get() as { cnt: number }
    ).cnt;
    if (blCount === 0) {
      const insertBl = this.db.prepare(
        'INSERT OR IGNORE INTO blacklist_domains (domain, reason) VALUES (?, ?)'
      );
      for (const bl of DEFAULT_BLACKLIST_DOMAINS) {
        insertBl.run(bl.domain, bl.reason);
      }
    }
  }

  async close(): Promise<void> {
    this.db.close();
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
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO domains (
        normalized_domain, original_url, source_type, source_seed, parent_domain, pivot_depth, health_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const info = stmt.run(
      input.normalized_domain,
      input.original_url,
      input.source_type,
      input.source_seed ?? null,
      input.parent_domain ?? null,
      input.pivot_depth ?? 0,
      input.health_status ?? 'pending'
    );
    if (info.changes > 0) {
      return { inserted: true, id: Number(info.lastInsertRowid) };
    }
    return { inserted: false, id: null };
  }

  async getDomainById(id: number): Promise<DomainItem | null> {
    const row = this.db
      .prepare('SELECT * FROM domains WHERE id = ?')
      .get(id) as DomainRow | undefined;
    return row ? rowToDomainItem(row) : null;
  }

  async getDomainByNormalized(domain: string): Promise<DomainItem | null> {
    const row = this.db
      .prepare('SELECT * FROM domains WHERE normalized_domain = ?')
      .get(domain.toLowerCase()) as DomainRow | undefined;
    return row ? rowToDomainItem(row) : null;
  }

  async getDomainsByIds(ids: number[]): Promise<DomainItem[]> {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => '?').join(',');
    const rows = this.db
      .prepare(`SELECT * FROM domains WHERE id IN (${placeholders})`)
      .all(...ids) as unknown as DomainRow[];
    return rows.map(rowToDomainItem);
  }

  async getPendingDomains(limit = 500): Promise<DomainItem[]> {
    const rows = this.db
      .prepare("SELECT * FROM domains WHERE health_status IN ('pending', 'checking') LIMIT ?")
      .all(limit) as unknown as DomainRow[];
    return rows.map(rowToDomainItem);
  }

  async listDomains(params: ListDomainsParams = {}): Promise<{
    items: DomainItem[];
    total: number;
    counts: QueueCounts;
  }> {
    const where: string[] = [];
    const args: Array<string | number> = [];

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
        where.push('health_status = ?');
        args.push(params.health_status);
      }
    }

    if (params.triage_status) {
      where.push('triage_status = ?');
      args.push(params.triage_status);
    }

    if (typeof params.min_score === 'number' && params.min_score > 0) {
      where.push('confidence_score >= ?');
      args.push(params.min_score);
    }

    if (params.search && params.search.trim().length > 0) {
      const q = `%${params.search.trim().toLowerCase()}%`;
      where.push(
        "(LOWER(normalized_domain) LIKE ? OR LOWER(COALESCE(page_title, '')) LIKE ? OR LOWER(COALESCE(source_seed, '')) LIKE ?)"
      );
      args.push(q, q, q);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    let orderSql = 'ORDER BY confidence_score DESC, id DESC';
    if (params.sort === 'newest') {
      orderSql = 'ORDER BY id DESC';
    } else if (params.sort === 'domain_asc') {
      orderSql = 'ORDER BY normalized_domain ASC';
    }

    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM domains ${whereSql}`)
      .get(...args) as { cnt: number };

    const limit = Math.min(Math.max(params.limit ?? 100, 1), 1000);
    const offset = Math.max(params.offset ?? 0, 0);

    const rows = (
      params.all
        ? this.db.prepare(`SELECT * FROM domains ${whereSql} ${orderSql}`).all(...args)
        : this.db
            .prepare(`SELECT * FROM domains ${whereSql} ${orderSql} LIMIT ? OFFSET ?`)
            .all(...args, limit, offset)
    ) as unknown as DomainRow[];

    return {
      items: rows.map(rowToDomainItem),
      total: totalRow.cnt,
      counts: await this.getQueueCounts(),
    };
  }

  async getQueueCounts(): Promise<QueueCounts> {
    const row = this.db
      .prepare(`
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
      `)
      .get() as Record<string, number | null>;

    return {
      queue_total: row.queue_total ?? 0,
      new_count: row.new_count ?? 0,
      claimed_count: row.claimed_count ?? 0,
      submitted_count: row.submitted_count ?? 0,
      valid_count: row.valid_count ?? 0,
      duplicate_count: row.duplicate_count ?? 0,
      rejected_count: row.rejected_count ?? 0,
      pending_count: row.pending_count ?? 0,
      manual_count: row.manual_count ?? 0,
      blocked_count: row.blocked_count ?? 0,
      parked_count: row.parked_count ?? 0,
      dead_count: row.dead_count ?? 0,
    };
  }

  async markDomainChecking(id: number): Promise<void> {
    this.db
      .prepare("UPDATE domains SET health_status = 'checking', updated_at = datetime('now') WHERE id = ?")
      .run(id);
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
    this.db
      .prepare(`
        UPDATE domains SET
          health_status = ?,
          final_url = ?,
          redirect_chain_json = ?,
          outbound_links_json = ?,
          http_status = ?,
          ip_address = ?,
          page_title = ?,
          meta_description = ?,
          confidence_score = ?,
          matched_keywords_json = ?,
          detection_notes = ?,
          trustpositif_blocked = ?,
          last_checked_at = datetime('now'),
          updated_at = datetime('now')
        WHERE id = ?
      `)
      .run(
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
        id
      );

    return this.getDomainById(id);
  }

  async claimDomain(id: number, claimerName: string): Promise<DomainItem | null> {
    this.db
      .prepare(`
        UPDATE domains SET
          triage_status = CASE WHEN triage_status = 'new' THEN 'claimed' ELSE triage_status END,
          claimed_by = COALESCE(claimed_by, ?),
          claimed_at = COALESCE(claimed_at, datetime('now')),
          updated_at = datetime('now')
        WHERE id = ?
      `)
      .run(claimerName || 'me', id);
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

    const claimer = (await this.getSettings()).claimer_name || 'me';
    const setClaim =
      nextTriage === 'claimed' && !current.claimed_at
        ? `, claimed_by = ?, claimed_at = datetime('now')`
        : '';

    const sql = `
      UPDATE domains SET
        triage_status = ?,
        health_status = ?,
        detection_notes = ?,
        updated_at = datetime('now')
        ${setClaim}
      WHERE id = ?
    `;

    if (setClaim) {
      this.db.prepare(sql).run(nextTriage, nextHealth, nextNotes, claimer, id);
    } else {
      this.db.prepare(sql).run(nextTriage, nextHealth, nextNotes, id);
    }
    return this.getDomainById(id);
  }

  async bulkUpdateTriage(ids: number[], triageStatus: TriageStatus): Promise<number> {
    if (ids.length === 0) return 0;
    const placeholders = ids.map(() => '?').join(',');
    const info = this.db
      .prepare(
        `UPDATE domains SET triage_status = ?, updated_at = datetime('now') WHERE id IN (${placeholders})`
      )
      .run(triageStatus, ...ids);
    return Number(info.changes);
  }

  async deleteDomain(id: number): Promise<boolean> {
    const info = this.db.prepare('DELETE FROM domains WHERE id = ?').run(id);
    return info.changes > 0;
  }

  // ---- Jobs ----

  async createJob(
    id: string,
    jobType: JobRow['job_type'],
    target: string | null,
    totalItems = 0
  ): Promise<JobItem> {
    this.db
      .prepare(
        `INSERT INTO jobs (id, job_type, target, status, total_items) VALUES (?, ?, ?, 'running', ?)`
      )
      .run(id, jobType, target, totalItems);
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

    this.db
      .prepare(`
        UPDATE jobs SET
          status = ?,
          total_items = ?,
          processed_items = ?,
          found_new = ?,
          skipped_duplicate = ?,
          error_message = ?,
          finished_at = CASE WHEN ? = 1 THEN datetime('now') ELSE finished_at END
        WHERE id = ?
      `)
      .run(
        patch.status ?? cur.status,
        patch.total_items ?? cur.total_items,
        patch.processed_items ?? cur.processed_items,
        patch.found_new ?? cur.found_new,
        patch.skipped_duplicate ?? cur.skipped_duplicate,
        patch.error_message !== undefined ? patch.error_message : cur.error_message,
        patch.finished ? 1 : 0,
        id
      );

    return this.getJob(id);
  }

  async appendJobLog(id: string, message: string): Promise<JobItem | null> {
    const cur = await this.getJob(id);
    if (!cur) return null;
    const logs = [...cur.logs, `[${new Date().toISOString().slice(11, 19)}] ${message}`].slice(-300);
    this.db
      .prepare('UPDATE jobs SET log_json = ? WHERE id = ?')
      .run(JSON.stringify(logs), id);
    return this.getJob(id);
  }

  async getJob(id: string): Promise<JobItem | null> {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as JobRow | undefined;
    return row ? rowToJobItem(row) : null;
  }

  async listJobs(limit = 25): Promise<JobItem[]> {
    const rows = this.db
      .prepare('SELECT * FROM jobs ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(limit) as unknown as JobRow[];
    return rows.map(rowToJobItem);
  }

  // ---- Settings / Keywords / Blacklist / TrustPositif ----

  async getSettings(): Promise<SettingsMap> {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as Array<{
      key: string;
      value: string;
    }>;
    return mapRawSettings(rows);
  }

  async setSettings(partial: Partial<SettingsMap>): Promise<SettingsMap> {
    const stmt = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    for (const [k, v] of Object.entries(partial)) {
      if (v !== undefined) {
        stmt.run(k, String(v));
      }
    }
    return this.getSettings();
  }

  async listKeywords(onlyEnabled = false): Promise<KeywordRow[]> {
    const sql = onlyEnabled
      ? 'SELECT * FROM keywords WHERE enabled = 1 ORDER BY weight DESC, term ASC'
      : 'SELECT * FROM keywords ORDER BY weight DESC, term ASC';
    return this.db.prepare(sql).all() as unknown as KeywordRow[];
  }

  async addKeyword(term: string, category: string, weight: number): Promise<KeywordRow> {
    const clean = term.trim().toLowerCase();
    this.db
      .prepare('INSERT INTO keywords (term, category, weight, enabled) VALUES (?, ?, ?, 1)')
      .run(clean, category || 'judol', Math.min(Math.max(weight, 1), 100));
    return this.db
      .prepare('SELECT * FROM keywords WHERE term = ?')
      .get(clean) as unknown as KeywordRow;
  }

  async updateKeyword(
    id: number,
    patch: { term?: string; category?: string; weight?: number; enabled?: boolean }
  ): Promise<KeywordRow | null> {
    const cur = this.db.prepare('SELECT * FROM keywords WHERE id = ?').get(id) as
      | KeywordRow
      | undefined;
    if (!cur) return null;
    this.db
      .prepare('UPDATE keywords SET term = ?, category = ?, weight = ?, enabled = ? WHERE id = ?')
      .run(
        patch.term !== undefined ? patch.term.trim().toLowerCase() : cur.term,
        patch.category !== undefined ? patch.category : cur.category,
        patch.weight !== undefined ? Math.min(Math.max(patch.weight, 1), 100) : cur.weight,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : cur.enabled,
        id
      );
    return this.db.prepare('SELECT * FROM keywords WHERE id = ?').get(id) as unknown as KeywordRow;
  }

  async deleteKeyword(id: number): Promise<boolean> {
    return this.db.prepare('DELETE FROM keywords WHERE id = ?').run(id).changes > 0;
  }

  async listBlacklist(): Promise<BlacklistRow[]> {
    return this.db
      .prepare('SELECT * FROM blacklist_domains ORDER BY domain ASC')
      .all() as unknown as BlacklistRow[];
  }

  async getBlacklistSet(): Promise<Set<string>> {
    const rows = this.db.prepare('SELECT domain FROM blacklist_domains').all() as Array<{
      domain: string;
    }>;
    return new Set(rows.map((r) => r.domain.toLowerCase()));
  }

  async addBlacklist(domain: string, reason = 'custom'): Promise<BlacklistRow> {
    const clean = domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    this.db
      .prepare('INSERT OR IGNORE INTO blacklist_domains (domain, reason) VALUES (?, ?)')
      .run(clean, reason);
    return this.db
      .prepare('SELECT * FROM blacklist_domains WHERE domain = ?')
      .get(clean) as unknown as BlacklistRow;
  }

  async deleteBlacklist(id: number): Promise<boolean> {
    return this.db.prepare('DELETE FROM blacklist_domains WHERE id = ?').run(id).changes > 0;
  }

  async replaceTrustPositifBlocklist(domains: string[]): Promise<number> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('DELETE FROM trustpositif_blocklist');
      const insert = this.db.prepare(
        'INSERT OR IGNORE INTO trustpositif_blocklist (domain) VALUES (?)'
      );
      for (const d of domains) {
        insert.run(d);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return this.getTrustPositifCount();
  }

  async getTrustPositifCount(): Promise<number> {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM trustpositif_blocklist')
      .get() as { cnt: number };
    return row.cnt;
  }

  async loadTrustPositifSet(): Promise<Set<string>> {
    const rows = this.db
      .prepare('SELECT domain FROM trustpositif_blocklist')
      .all() as Array<{ domain: string }>;
    return new Set(rows.map((r) => r.domain));
  }

  // ---- Migration ----

  async exportAllForMigration(): Promise<DatabaseDump> {
    const domains = this.db
      .prepare('SELECT * FROM domains ORDER BY id ASC')
      .all() as unknown as DomainRow[];
    const jobs = this.db
      .prepare('SELECT * FROM jobs ORDER BY created_at ASC')
      .all() as unknown as JobRow[];
    const settingsRows = this.db.prepare('SELECT key, value FROM settings').all() as Array<{
      key: string;
      value: string;
    }>;
    const settings: Record<string, string> = {};
    for (const r of settingsRows) {
      settings[r.key] = r.value;
    }
    const keywords = this.db
      .prepare('SELECT * FROM keywords ORDER BY id ASC')
      .all() as unknown as KeywordRow[];
    const blacklist = this.db
      .prepare('SELECT * FROM blacklist_domains ORDER BY id ASC')
      .all() as unknown as BlacklistRow[];
    const tpRows = this.db
      .prepare('SELECT domain FROM trustpositif_blocklist')
      .all() as Array<{ domain: string }>;

    return {
      domains,
      jobs,
      settings,
      keywords,
      blacklist,
      trustpositif: tpRows.map((r) => r.domain),
    };
  }

  async importFromMigration(dump: DatabaseDump): Promise<Omit<MigrationResult, 'direction'>> {
    let domainsInserted = 0;
    let jobsInserted = 0;
    let keywordsInserted = 0;
    let blacklistInserted = 0;
    let trustpositifInserted = 0;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const insertDomain = this.db.prepare(`
        INSERT OR IGNORE INTO domains (
          normalized_domain, original_url, final_url, redirect_chain_json, outbound_links_json,
          source_type, source_seed, parent_domain, pivot_depth, health_status, triage_status,
          http_status, ip_address, page_title, meta_description, confidence_score,
          matched_keywords_json, detection_notes, trustpositif_blocked, claimed_by, claimed_at,
          last_checked_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const d of dump.domains) {
        const info = insertDomain.run(
          d.normalized_domain,
          d.original_url,
          d.final_url,
          d.redirect_chain_json,
          d.outbound_links_json,
          d.source_type,
          d.source_seed,
          d.parent_domain ?? null,
          d.pivot_depth ?? 0,
          d.health_status,
          d.triage_status,
          d.http_status,
          d.ip_address,
          d.page_title,
          d.meta_description,
          d.confidence_score,
          d.matched_keywords_json,
          d.detection_notes,
          d.trustpositif_blocked,
          d.claimed_by,
          d.claimed_at,
          d.last_checked_at,
          d.created_at,
          d.updated_at
        );
        if (info.changes > 0) domainsInserted++;
      }

      const insertJob = this.db.prepare(`
        INSERT OR IGNORE INTO jobs (
          id, job_type, target, status, total_items, processed_items, found_new,
          skipped_duplicate, log_json, error_message, created_at, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const j of dump.jobs) {
        const info = insertJob.run(
          j.id,
          j.job_type,
          j.target,
          j.status,
          j.total_items,
          j.processed_items,
          j.found_new,
          j.skipped_duplicate,
          j.log_json,
          j.error_message,
          j.created_at,
          j.finished_at
        );
        if (info.changes > 0) jobsInserted++;
      }

      const insertKw = this.db.prepare(
        'INSERT OR IGNORE INTO keywords (term, category, weight, enabled) VALUES (?, ?, ?, ?)'
      );
      for (const kw of dump.keywords) {
        const info = insertKw.run(kw.term, kw.category, kw.weight, kw.enabled);
        if (info.changes > 0) keywordsInserted++;
      }

      const insertBl = this.db.prepare(
        'INSERT OR IGNORE INTO blacklist_domains (domain, reason) VALUES (?, ?)'
      );
      for (const bl of dump.blacklist) {
        const info = insertBl.run(bl.domain, bl.reason);
        if (info.changes > 0) blacklistInserted++;
      }

      const insertTp = this.db.prepare(
        'INSERT OR IGNORE INTO trustpositif_blocklist (domain) VALUES (?)'
      );
      for (const tp of dump.trustpositif) {
        const info = insertTp.run(tp);
        if (info.changes > 0) trustpositifInserted++;
      }

      const existingRows = this.db.prepare('SELECT key, value FROM settings').all() as Array<{
        key: string;
        value: string;
      }>;
      const existingSettings = new Map(existingRows.map((r) => [r.key, r.value]));
      const upsertSetting = this.db.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      );
      for (const [k, v] of Object.entries(dump.settings)) {
        const curVal = existingSettings.get(k);
        if (k === 'urlscan_api_key' && !v && curVal) continue;
        if (curVal === undefined || curVal === DEFAULT_SETTINGS_RAW[k] || curVal === '') {
          upsertSetting.run(k, v);
        }
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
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
