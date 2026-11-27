export type HealthStatus =
  | 'pending'
  | 'checking'
  | 'alive'
  | 'cf_challenge'
  | 'dead'
  | 'parked'
  | 'blocked_isp'
  | 'blocked_trustpositif';

export type TriageStatus =
  | 'new'
  | 'claimed'
  | 'submitted'
  | 'valid'
  | 'duplicate'
  | 'rejected';

export type SourceType =
  | 'seed_crtsh'
  | 'seed_urlscan'
  | 'seed_html'
  | 'pivot_outbound'
  | 'pivot_redirect'
  | 'bulk_import'
  | 'manual';

export type PivotSource = 'crtsh' | 'urlscan' | 'html';

export type DomainView = 'queue' | 'manual' | 'archive' | 'all';

export interface RedirectHop {
  url: string;
  status_code: number;
}

export interface OutboundLink {
  url: string;
  normalized_domain: string;
  label: string;
  priority: boolean;
}

export interface MatchedKeyword {
  keyword: string;
  weight: number;
  location: 'title' | 'meta' | 'body' | 'domain' | 'signal';
}

export interface DomainRow {
  id: number;
  normalized_domain: string;
  original_url: string;
  final_url: string | null;
  redirect_chain_json: string;
  outbound_links_json: string;
  source_type: SourceType;
  source_seed: string | null;
  parent_domain: string | null;
  pivot_depth: number;
  health_status: HealthStatus;
  triage_status: TriageStatus;
  http_status: number | null;
  ip_address: string | null;
  page_title: string | null;
  meta_description: string | null;
  confidence_score: number;
  matched_keywords_json: string;
  detection_notes: string | null;
  trustpositif_blocked: number;
  claimed_by: string | null;
  claimed_at: string | null;
  last_checked_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface DomainItem {
  id: number;
  normalized_domain: string;
  original_url: string;
  final_url: string | null;
  redirect_chain: RedirectHop[];
  outbound_links: OutboundLink[];
  source_type: SourceType;
  source_seed: string | null;
  parent_domain: string | null;
  pivot_depth: number;
  health_status: HealthStatus;
  triage_status: TriageStatus;
  http_status: number | null;
  ip_address: string | null;
  page_title: string | null;
  meta_description: string | null;
  confidence_score: number;
  matched_keywords: MatchedKeyword[];
  detection_notes: string | null;
  trustpositif_blocked: boolean;
  claimed_by: string | null;
  claimed_at: string | null;
  last_checked_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface QueueCounts {
  queue_total: number;
  new_count: number;
  claimed_count: number;
  submitted_count: number;
  valid_count: number;
  duplicate_count: number;
  rejected_count: number;
  pending_count: number;
  manual_count: number;
  blocked_count: number;
  parked_count: number;
  dead_count: number;
}

export interface JobRow {
  id: string;
  job_type: 'pivot' | 'validate' | 'bulk_import' | 'trustpositif_sync';
  target: string | null;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  total_items: number;
  processed_items: number;
  found_new: number;
  skipped_duplicate: number;
  log_json: string;
  error_message: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface JobItem {
  id: string;
  job_type: 'pivot' | 'validate' | 'bulk_import' | 'trustpositif_sync';
  target: string | null;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  total_items: number;
  processed_items: number;
  found_new: number;
  skipped_duplicate: number;
  logs: string[];
  error_message: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface KeywordRow {
  id: number;
  term: string;
  category: string;
  weight: number;
  enabled: number;
}

export interface BlacklistRow {
  id: number;
  domain: string;
  reason: string;
}

export interface DeepPivotConfig {
  enabled: boolean;
  max_depth: number; // 0 = unlimited, 1..20
  max_domains: number; // 10..5000
  min_score_to_expand: number; // 0..100
  expand_priority_links: boolean;
  expand_redirects: boolean;
  osint_delay_ms: number; // 200..5000
}

export interface SettingsMap {
  copy_format: 'https' | 'bare';
  concurrency: number;
  timeout_ms: number;
  claimer_name: string;
  urlscan_api_key: string;
  dns_check_enabled: boolean;
  dns_filter_server: string;
  trustpositif_source_url: string;
  trustpositif_last_sync: string;
  auto_pivot_default: boolean;
  auto_pivot_max_depth: number;
  auto_pivot_max_domains: number;
  auto_pivot_min_score: number;
  auto_pivot_osint_delay_ms: number;
}

export interface IngestBulkResult {
  total_extracted: number;
  inserted: number;
  duplicates: number;
  blacklisted: number;
  invalid: number;
  inserted_ids: number[];
  job_id: string | null;
}
