import { DEFAULT_SETTINGS_RAW } from '../config.js';
import type {
  BlacklistRow,
  DomainItem,
  DomainRow,
  DomainView,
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

export type DatabaseProvider = 'sqlite' | 'supabase';

export interface DatabaseConfig {
  provider: DatabaseProvider;
  supabase_url: string;
}

export interface DatabaseInfo {
  provider: DatabaseProvider;
  sqlite_path: string;
  supabase_url_masked: string;
  has_supabase_url: boolean;
}

export interface ConnectionTestResult {
  ok: boolean;
  provider: DatabaseProvider;
  latency_ms: number;
  domain_count?: number;
  error?: string;
}

export interface TableMigrationStats {
  inserted: number;
  skipped: number;
}

export type MigrationDirection = 'sqlite_to_supabase' | 'supabase_to_sqlite';

export interface MigrationResult {
  direction: MigrationDirection;
  domains: TableMigrationStats;
  jobs: TableMigrationStats;
  keywords: TableMigrationStats;
  blacklist: TableMigrationStats;
  trustpositif: TableMigrationStats;
  settings_synced: boolean;
}

export interface DatabaseDump {
  domains: DomainRow[];
  jobs: JobRow[];
  settings: Record<string, string>;
  keywords: KeywordRow[];
  blacklist: BlacklistRow[];
  trustpositif: string[];
}

export interface ListDomainsParams {
  view?: DomainView;
  health_status?: HealthStatus | 'blocked_any' | '';
  triage_status?: TriageStatus | '';
  min_score?: number;
  search?: string;
  sort?: 'confidence_desc' | 'newest' | 'domain_asc';
  limit?: number;
  offset?: number;
  all?: boolean;
}

export interface DatabaseAdapter {
  readonly provider: DatabaseProvider;
  readonly locationLabel: string;

  init(): Promise<void>;
  close(): Promise<void>;

  insertDomainIgnore(input: {
    normalized_domain: string;
    original_url: string;
    source_type: SourceType;
    source_seed?: string | null;
    parent_domain?: string | null;
    pivot_depth?: number;
    health_status?: HealthStatus;
  }): Promise<{ inserted: boolean; id: number | null }>;

  getDomainById(id: number): Promise<DomainItem | null>;
  getDomainByNormalized(domain: string): Promise<DomainItem | null>;
  getDomainsByIds(ids: number[]): Promise<DomainItem[]>;
  getPendingDomains(limit?: number): Promise<DomainItem[]>;
  listDomains(params?: ListDomainsParams): Promise<{
    items: DomainItem[];
    total: number;
    counts: QueueCounts;
  }>;
  getQueueCounts(): Promise<QueueCounts>;
  markDomainChecking(id: number): Promise<void>;
  updateDomainValidation(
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
  ): Promise<DomainItem | null>;
  claimDomain(id: number, claimerName: string): Promise<DomainItem | null>;
  updateDomainTriage(
    id: number,
    patch: { triage_status?: TriageStatus; health_status?: HealthStatus; detection_notes?: string | null }
  ): Promise<DomainItem | null>;
  bulkUpdateTriage(ids: number[], triageStatus: TriageStatus): Promise<number>;
  deleteDomain(id: number): Promise<boolean>;

  createJob(
    id: string,
    jobType: JobRow['job_type'],
    target: string | null,
    totalItems?: number
  ): Promise<JobItem>;
  updateJob(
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
  ): Promise<JobItem | null>;
  appendJobLog(id: string, message: string): Promise<JobItem | null>;
  getJob(id: string): Promise<JobItem | null>;
  listJobs(limit?: number): Promise<JobItem[]>;

  getSettings(): Promise<SettingsMap>;
  setSettings(partial: Partial<SettingsMap>): Promise<SettingsMap>;

  listKeywords(onlyEnabled?: boolean): Promise<KeywordRow[]>;
  addKeyword(term: string, category: string, weight: number): Promise<KeywordRow>;
  updateKeyword(
    id: number,
    patch: { term?: string; category?: string; weight?: number; enabled?: boolean }
  ): Promise<KeywordRow | null>;
  deleteKeyword(id: number): Promise<boolean>;

  listBlacklist(): Promise<BlacklistRow[]>;
  getBlacklistSet(): Promise<Set<string>>;
  addBlacklist(domain: string, reason?: string): Promise<BlacklistRow>;
  deleteBlacklist(id: number): Promise<boolean>;

  replaceTrustPositifBlocklist(domains: string[]): Promise<number>;
  getTrustPositifCount(): Promise<number>;
  loadTrustPositifSet(): Promise<Set<string>>;

  exportAllForMigration(): Promise<DatabaseDump>;
  importFromMigration(dump: DatabaseDump): Promise<Omit<MigrationResult, 'direction'>>;
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function rowToDomainItem(row: DomainRow): DomainItem {
  return {
    id: Number(row.id),
    normalized_domain: row.normalized_domain,
    original_url: row.original_url,
    final_url: row.final_url,
    redirect_chain: safeJsonParse<RedirectHop[]>(row.redirect_chain_json, []),
    outbound_links: safeJsonParse<OutboundLink[]>(row.outbound_links_json, []),
    source_type: row.source_type,
    source_seed: row.source_seed,
    parent_domain: row.parent_domain ?? null,
    pivot_depth: Number(row.pivot_depth ?? 0),
    health_status: row.health_status,
    triage_status: row.triage_status,
    http_status: row.http_status === null || row.http_status === undefined ? null : Number(row.http_status),
    ip_address: row.ip_address,
    page_title: row.page_title,
    meta_description: row.meta_description,
    confidence_score: Number(row.confidence_score ?? 0),
    matched_keywords: safeJsonParse<MatchedKeyword[]>(row.matched_keywords_json, []),
    detection_notes: row.detection_notes,
    trustpositif_blocked: Number(row.trustpositif_blocked) === 1,
    claimed_by: row.claimed_by,
    claimed_at: row.claimed_at,
    last_checked_at: row.last_checked_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function rowToJobItem(row: JobRow): JobItem {
  return {
    id: row.id,
    job_type: row.job_type,
    target: row.target,
    status: row.status,
    total_items: Number(row.total_items ?? 0),
    processed_items: Number(row.processed_items ?? 0),
    found_new: Number(row.found_new ?? 0),
    skipped_duplicate: Number(row.skipped_duplicate ?? 0),
    logs: safeJsonParse<string[]>(row.log_json, []),
    error_message: row.error_message,
    created_at: row.created_at,
    finished_at: row.finished_at,
  };
}

export function mapRawSettings(rows: Array<{ key: string; value: string }>): SettingsMap {
  const map: Record<string, string> = { ...DEFAULT_SETTINGS_RAW };
  for (const r of rows) map[r.key] = r.value;

  const parseBoundedInt = (
    raw: string | undefined,
    fallback: number,
    min: number,
    max: number
  ): number => {
    const n = Number.parseInt(raw ?? '', 10);
    return Number.isNaN(n) ? fallback : Math.min(Math.max(n, min), max);
  };

  return {
    copy_format: map.copy_format === 'bare' ? 'bare' : 'https',
    concurrency: parseBoundedInt(map.concurrency, 20, 1, 60),
    timeout_ms: parseBoundedInt(map.timeout_ms, 10000, 2000, 30000),
    claimer_name: map.claimer_name || 'me',
    urlscan_api_key: map.urlscan_api_key || '',
    dns_check_enabled: map.dns_check_enabled !== 'false',
    dns_filter_server: map.dns_filter_server || '180.131.144.144',
    trustpositif_source_url:
      map.trustpositif_source_url || DEFAULT_SETTINGS_RAW.trustpositif_source_url,
    trustpositif_last_sync: map.trustpositif_last_sync || '',
    auto_pivot_default: map.auto_pivot_default !== 'false',
    auto_pivot_max_depth: parseBoundedInt(map.auto_pivot_max_depth, 5, 0, 20),
    auto_pivot_max_domains: parseBoundedInt(map.auto_pivot_max_domains, 500, 10, 5000),
    auto_pivot_min_score: parseBoundedInt(map.auto_pivot_min_score, 25, 0, 100),
    auto_pivot_osint_delay_ms: parseBoundedInt(map.auto_pivot_osint_delay_ms, 800, 200, 5000),
  };
}
