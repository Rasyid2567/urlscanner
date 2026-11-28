import type {
  BlacklistRow,
  ConnectionTestResult,
  DatabaseInfo,
  DatabaseProvider,
  DeepPivotConfig,
  DomainItem,
  HealthStatus,
  IngestBulkResult,
  JobItem,
  KeywordRow,
  MigrationDirection,
  MigrationResult,
  PivotSource,
  QueueCounts,
  SettingsMap,
  TriageStatus,
} from '../types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, init);
  if (!resp.ok) {
    const body = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `HTTP ${resp.status}`);
  }
  return resp.json() as Promise<T>;
}

export interface ListDomainsQuery {
  view?: 'queue' | 'manual' | 'archive' | 'all';
  health_status?: string;
  triage_status?: string;
  min_score?: number;
  search?: string;
  sort?: 'confidence_desc' | 'newest' | 'domain_asc';
  limit?: number;
  offset?: number;
}

export const api = {
  getHealth: () =>
    request<{ status: string; version: string; counts: QueueCounts }>('/api/health'),

  listDomains: (q: ListDomainsQuery) => {
    const params = new URLSearchParams();
    if (q.view) params.set('view', q.view);
    if (q.health_status) params.set('health_status', q.health_status);
    if (q.triage_status) params.set('triage_status', q.triage_status);
    if (q.min_score) params.set('min_score', String(q.min_score));
    if (q.search) params.set('search', q.search);
    if (q.sort) params.set('sort', q.sort);
    if (q.limit) params.set('limit', String(q.limit));
    if (q.offset) params.set('offset', String(q.offset));
    return request<{ items: DomainItem[]; total: number; counts: QueueCounts }>(
      `/api/domains?${params.toString()}`
    );
  },

  getDomain: (id: number) => request<{ domain: DomainItem }>(`/api/domains/${id}`),

  claimDomain: (id: number) =>
    request<{ domain: DomainItem; copy_text: string; counts: QueueCounts }>(
      `/api/domains/${id}/claim`,
      { method: 'POST' }
    ),

  updateDomain: (
    id: number,
    patch: {
      triage_status?: TriageStatus;
      health_status?: HealthStatus;
      detection_notes?: string | null;
    }
  ) =>
    request<{ domain: DomainItem; counts: QueueCounts }>(`/api/domains/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),

  recheckDomain: (id: number) =>
    request<{ job: JobItem }>(`/api/domains/${id}/recheck`, { method: 'POST' }),

  bulkUpdateStatus: (ids: number[], triage_status: TriageStatus) =>
    request<{ updated: number; counts: QueueCounts }>('/api/domains/bulk-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, triage_status }),
    }),

  deleteDomain: (id: number) =>
    request<{ deleted: boolean; counts: QueueCounts }>(`/api/domains/${id}`, {
      method: 'DELETE',
    }),

  exportUrl: (format: 'txt' | 'csv', q: ListDomainsQuery) => {
    const params = new URLSearchParams({ format });
    if (q.view) params.set('view', q.view);
    if (q.health_status) params.set('health_status', q.health_status);
    if (q.triage_status) params.set('triage_status', q.triage_status);
    if (q.min_score) params.set('min_score', String(q.min_score));
    if (q.search) params.set('search', q.search);
    return `/api/domains/export?${params.toString()}`;
  },

  ingestBulkText: (raw_text: string, source_seed?: string, auto_pivot?: boolean) =>
    request<IngestBulkResult>('/api/ingest/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw_text, source_seed, auto_pivot }),
    }),

  ingestBulkFile: (file: File, raw_text = '', auto_pivot = false) => {
    const form = new FormData();
    form.append('file', file);
    if (raw_text) form.append('raw_text', raw_text);
    if (auto_pivot) form.append('auto_pivot', 'true');
    return request<IngestBulkResult>('/api/ingest/bulk', {
      method: 'POST',
      body: form,
    });
  },

  startPivot: (payload: {
    seed?: string;
    seeds?: string[];
    domain_id?: number;
    sources?: PivotSource[];
    deep?: boolean | Partial<DeepPivotConfig>;
  }) =>
    request<{ job: JobItem }>('/api/ingest/pivot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  listJobs: () => request<{ jobs: JobItem[] }>('/api/jobs'),

  cancelJob: (id: string) =>
    request<{ job: JobItem }>(`/api/jobs/${id}/cancel`, { method: 'POST' }),

  getSettings: () =>
    request<{ settings: SettingsMap; trustpositif_count: number }>('/api/settings'),

  updateSettings: (patch: Partial<SettingsMap>) =>
    request<{ settings: SettingsMap }>('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),

  listKeywords: () => request<{ keywords: KeywordRow[] }>('/api/settings/keywords'),

  addKeyword: (term: string, category: string, weight: number) =>
    request<{ keyword: KeywordRow }>('/api/settings/keywords', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ term, category, weight }),
    }),

  updateKeyword: (
    id: number,
    patch: { term?: string; category?: string; weight?: number; enabled?: boolean }
  ) =>
    request<{ keyword: KeywordRow }>(`/api/settings/keywords/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),

  deleteKeyword: (id: number) =>
    request<{ deleted: boolean }>(`/api/settings/keywords/${id}`, { method: 'DELETE' }),

  listBlacklist: () => request<{ blacklist: BlacklistRow[] }>('/api/settings/blacklist'),

  addBlacklist: (domain: string, reason = 'custom') =>
    request<{ item: BlacklistRow }>('/api/settings/blacklist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ domain, reason }),
    }),

  deleteBlacklist: (id: number) =>
    request<{ deleted: boolean }>(`/api/settings/blacklist/${id}`, { method: 'DELETE' }),

  syncTrustPositif: (source_url?: string) =>
    request<{ job: JobItem }>('/api/settings/trustpositif/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_url }),
    }),

  getDatabaseSettings: () =>
    request<{ database: DatabaseInfo; active_jobs: boolean }>('/api/settings/database'),

  testDatabaseConnection: (payload: { provider?: DatabaseProvider; supabase_url?: string }) =>
    fetch('/api/settings/database/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).then((r) => r.json() as Promise<ConnectionTestResult>),

  updateDatabaseSettings: (payload: { provider: DatabaseProvider; supabase_url?: string }) =>
    request<{ database: DatabaseInfo }>('/api/settings/database', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  migrateDatabase: (payload: { direction: MigrationDirection; supabase_url?: string }) =>
    request<{ result: MigrationResult }>('/api/settings/database/migrate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
};
