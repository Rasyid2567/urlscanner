import { Agent, fetch as undiciFetch } from 'undici';
import {
  CHROME_USER_AGENT,
  GENERIC_BRAND_STOPWORDS,
  ISP_BLOCK_URL_PATTERNS,
  KNOWN_CDN_IPS_PREFIXES,
  PARKING_URL_PATTERNS,
} from '../config.js';
import type { DeepPivotConfig, DomainItem, PivotSource, SourceType } from '../types.js';
import { normalizeCandidate } from './normalizer.js';
import { extractMetaRefreshUrl, extractOutboundLinks, type FetchLike } from './validator.js';

export interface PivotCandidate {
  normalized_domain: string;
  original_url: string;
  source_type: SourceType;
}

export interface PivotResult {
  candidates: PivotCandidate[];
  logs: string[];
}

export interface PivotSessionDedupe {
  pivotedDomains: Set<string>;
  queriedCrtBrands: Set<string>;
  queriedUrlscanQueries: Set<string>;
  queriedIps: Set<string>;
  queriedTitles: Set<string>;
  crtCooldownUntil: number;
  urlscanCooldownUntil: number;
  lastCrtCallAt: number;
  lastUrlscanCallAt: number;
}

export function createPivotSessionDedupe(): PivotSessionDedupe {
  return {
    pivotedDomains: new Set(),
    queriedCrtBrands: new Set(),
    queriedUrlscanQueries: new Set(),
    queriedIps: new Set(),
    queriedTitles: new Set(),
    crtCooldownUntil: 0,
    urlscanCooldownUntil: 0,
    lastCrtCallAt: 0,
    lastUrlscanCallAt: 0,
  };
}

const insecureAgent = new Agent({ connect: { rejectUnauthorized: false } });

async function defaultFetch(
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    redirect?: 'manual' | 'follow';
    signal?: AbortSignal;
  }
): Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }> {
  return undiciFetch(url, {
    ...init,
    dispatcher: insecureAgent,
  }) as unknown as Promise<{
    status: number;
    headers: { get(name: string): string | null };
    text(): Promise<string>;
  }>;
}

function combineSignals(timeoutSignal: AbortSignal, externalSignal?: AbortSignal): AbortSignal {
  return externalSignal ? AbortSignal.any([timeoutSignal, externalSignal]) : timeoutSignal;
}

async function waitWithAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  if (ms <= 0) return true;
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isNoiseRedirectUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    ISP_BLOCK_URL_PATTERNS.some((p) => lower.includes(p)) ||
    PARKING_URL_PATTERNS.some((p) => lower.includes(p))
  );
}

export function isSharedCdnIp(ip: string | null | undefined): boolean {
  if (!ip) return true;
  return KNOWN_CDN_IPS_PREFIXES.some((prefix) => ip.startsWith(prefix));
}

export function extractBrandKeyword(seed: string): string {
  const clean = seed
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0] ?? '';
  if (clean.includes('.')) {
    return clean.split('.')[0] || clean;
  }
  return clean;
}

export async function pivotCrtSh(
  seed: string,
  blacklistSet: Set<string>,
  fetchFn: FetchLike = defaultFetch,
  opts?: {
    dedupe?: PivotSessionDedupe;
    osintDelayMs?: number;
    signal?: AbortSignal;
    isRootSeed?: boolean;
  }
): Promise<PivotResult> {
  if (opts?.signal?.aborted) {
    return { candidates: [], logs: [] };
  }

  const logs: string[] = [];
  const candidates: PivotCandidate[] = [];
  const seen = new Set<string>();
  const queryTerm = extractBrandKeyword(seed);
  if (!queryTerm || queryTerm.length < 3) {
    return { candidates: [], logs: ['CRT.sh skipped: keyword must be at least 3 characters'] };
  }

  if (!opts?.isRootSeed && GENERIC_BRAND_STOPWORDS.has(queryTerm)) {
    return { candidates: [], logs: [] };
  }

  const dedupe = opts?.dedupe;
  if (dedupe) {
    if (dedupe.queriedCrtBrands.has(queryTerm)) {
      return { candidates: [], logs: [] };
    }
    if (dedupe.crtCooldownUntil > Date.now()) {
      return { candidates: [], logs: [] };
    }
    const spacing = Math.max(0, dedupe.lastCrtCallAt + (opts?.osintDelayMs ?? 0) - Date.now());
    if (spacing > 0) {
      const ok = await waitWithAbort(spacing, opts?.signal);
      if (!ok) return { candidates, logs };
    }
    dedupe.queriedCrtBrands.add(queryTerm);
    dedupe.lastCrtCallAt = Date.now();
  }

  const url = `https://crt.sh/?q=${encodeURIComponent(`%${queryTerm}%`)}&output=json`;
  let body = '';
  let lastStatus = 0;

  for (let attempt = 0; attempt < 2; attempt++) {
    if (opts?.signal?.aborted) {
      return { candidates, logs };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const resp = await fetchFn(url, {
        method: 'GET',
        signal: combineSignals(controller.signal, opts?.signal),
        headers: {
          'User-Agent': CHROME_USER_AGENT,
          Accept: 'application/json',
        },
      });
      lastStatus = resp.status;
      if (resp.status === 200) {
        body = await resp.text();
        break;
      }
      if (resp.status === 502 || resp.status === 503 || resp.status === 429) {
        if (attempt === 0) {
          const ok = await waitWithAbort(1000, opts?.signal);
          if (!ok) return { candidates, logs };
          continue;
        }
        if (dedupe) {
          dedupe.crtCooldownUntil = Date.now() + 60_000;
        }
        logs.push(`CRT.sh HTTP ${resp.status}`);
        return { candidates, logs };
      }
      logs.push(`CRT.sh HTTP ${resp.status}`);
      return { candidates, logs };
    } catch (err) {
      if (opts?.signal?.aborted) {
        return { candidates, logs };
      }
      if (attempt === 1) {
        logs.push(`CRT.sh failed: ${err instanceof Error ? err.message : String(err)}`);
        return { candidates, logs };
      }
    } finally {
      clearTimeout(timer);
    }
  }

  if (!body) {
    logs.push(`CRT.sh returned no data (HTTP ${lastStatus})`);
    return { candidates, logs };
  }

  try {
    const entries = JSON.parse(body) as Array<{ name_value?: string; common_name?: string }>;
    for (const entry of entries) {
      const rawNames = [entry.common_name ?? '', ...(entry.name_value ?? '').split('\n')];
      for (const raw of rawNames) {
        const norm = normalizeCandidate(raw, blacklistSet);
        if (norm.ok && !seen.has(norm.normalized_domain)) {
          seen.add(norm.normalized_domain);
          candidates.push({
            normalized_domain: norm.normalized_domain,
            original_url: norm.original_url,
            source_type: 'seed_crtsh',
          });
        }
      }
    }
    logs.push(`CRT.sh: found ${candidates.length} unique domains for "${queryTerm}"`);
  } catch {
    logs.push('CRT.sh returned non-JSON response');
  }

  return { candidates, logs };
}

export async function pivotUrlScan(
  seed: string,
  options: {
    apiKey?: string;
    knownIp?: string | null;
    knownTitle?: string | null;
    dedupe?: PivotSessionDedupe;
    osintDelayMs?: number;
    signal?: AbortSignal;
    isRootSeed?: boolean;
  },
  blacklistSet: Set<string>,
  fetchFn: FetchLike = defaultFetch
): Promise<PivotResult> {
  if (options.signal?.aborted) {
    return { candidates: [], logs: [] };
  }

  const dedupe = options.dedupe;
  if (dedupe && dedupe.urlscanCooldownUntil > Date.now()) {
    return { candidates: [], logs: [] };
  }

  const logs: string[] = [];
  const candidates: PivotCandidate[] = [];
  const seen = new Set<string>();
  const brand = extractBrandKeyword(seed);
  const hasApiKey = Boolean(options.apiKey && options.apiKey.trim());
  const allowBrandWildcard =
    hasApiKey && Boolean(options.isRootSeed || !GENERIC_BRAND_STOPWORDS.has(brand));

  const queries: string[] = [];
  if (seed.includes('.')) {
    const cleanDomain = seed.replace(/^https?:\/\//i, '').split('/')[0] ?? seed;
    queries.push(
      allowBrandWildcard
        ? `domain:*${brand}* OR page.domain:${cleanDomain}`
        : `page.domain:${cleanDomain} OR domain:${cleanDomain}`
    );
  } else if (brand) {
    queries.push(
      allowBrandWildcard ? `domain:*${brand}* OR page.title:"${brand}"` : `page.title:"${brand}"`
    );
  }

  if (options.knownIp && !isSharedCdnIp(options.knownIp)) {
    if (!dedupe || !dedupe.queriedIps.has(options.knownIp)) {
      dedupe?.queriedIps.add(options.knownIp);
      queries.push(`page.ip:${options.knownIp}`);
    }
  }
  if (options.knownTitle && options.knownTitle.trim().length >= 8) {
    const safeTitle = options.knownTitle.replace(/["\\]/g, '').slice(0, 60).trim();
    if (safeTitle.length >= 8) {
      const titleKey = safeTitle.toLowerCase();
      if (!dedupe || !dedupe.queriedTitles.has(titleKey)) {
        dedupe?.queriedTitles.add(titleKey);
        queries.push(`page.title:"${safeTitle}"`);
      }
    }
  }

  const filteredQueries = queries
    .filter((q) => !dedupe || !dedupe.queriedUrlscanQueries.has(q))
    .slice(0, 3);

  if (filteredQueries.length === 0) {
    return { candidates: [], logs: [] };
  }

  const headers: Record<string, string> = {
    'User-Agent': CHROME_USER_AGENT,
    Accept: 'application/json',
  };
  if (hasApiKey && options.apiKey) {
    headers['API-Key'] = options.apiKey.trim();
  }

  for (const q of filteredQueries) {
    if (options.signal?.aborted) break;
    if (dedupe) {
      if (dedupe.urlscanCooldownUntil > Date.now()) break;
      const spacing = Math.max(
        0,
        dedupe.lastUrlscanCallAt + (options.osintDelayMs ?? 0) - Date.now()
      );
      if (spacing > 0) {
        const ok = await waitWithAbort(spacing, options.signal);
        if (!ok) break;
      }
      dedupe.queriedUrlscanQueries.add(q);
      dedupe.lastUrlscanCallAt = Date.now();
    }

    const url = `https://urlscan.io/api/v1/search/?q=${encodeURIComponent(q)}&size=100`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const resp = await fetchFn(url, {
        method: 'GET',
        signal: combineSignals(controller.signal, options.signal),
        headers,
      });

      if (resp.status === 429) {
        const resetAfter = resp.headers.get('X-Rate-Limit-Reset-After') ?? '60';
        const resetSec = Math.max(1, Number.parseInt(resetAfter, 10) || 60);
        if (dedupe) {
          dedupe.urlscanCooldownUntil = Date.now() + resetSec * 1000;
        }
        logs.push(`URLScan.io rate limit (429), resets in ${resetAfter}s`);
        break;
      }
      if (resp.status === 403) {
        logs.push(
          `URLScan.io HTTP 403 for "${q}" (add a free URLScan API Key in Settings for wildcard search)`
        );
        continue;
      }
      if (resp.status !== 200) {
        logs.push(`URLScan.io HTTP ${resp.status} for query "${q}"`);
        continue;
      }

      const data = JSON.parse(await resp.text()) as {
        results?: Array<{ page?: { domain?: string; url?: string }; task?: { url?: string } }>;
      };
      for (const item of data.results ?? []) {
        const raw = item.page?.url ?? item.page?.domain ?? item.task?.url ?? '';
        const norm = normalizeCandidate(raw, blacklistSet);
        if (norm.ok && !seen.has(norm.normalized_domain)) {
          seen.add(norm.normalized_domain);
          candidates.push({
            normalized_domain: norm.normalized_domain,
            original_url: norm.original_url,
            source_type: 'seed_urlscan',
          });
        }
      }
    } catch (err) {
      if (options.signal?.aborted) break;
      logs.push(`URLScan.io failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  logs.push(`URLScan.io: found ${candidates.length} unique domains`);
  return { candidates, logs };
}

export async function pivotHtmlAmp(
  seed: string,
  blacklistSet: Set<string>,
  fetchFn: FetchLike = defaultFetch,
  opts?: { signal?: AbortSignal }
): Promise<PivotResult> {
  if (opts?.signal?.aborted) {
    return { candidates: [], logs: [] };
  }

  const logs: string[] = [];
  const candidates: PivotCandidate[] = [];
  const seen = new Set<string>();

  const seedNorm = normalizeCandidate(seed, new Set());
  if (!seedNorm.ok) {
    return { candidates: [], logs: ['HTML/AMP Extractor skipped: seed is not a URL or domain'] };
  }

  const addUrlCandidate = (rawUrl: string) => {
    if (isNoiseRedirectUrl(rawUrl)) return;
    const norm = normalizeCandidate(rawUrl, blacklistSet);
    if (norm.ok && !seen.has(norm.normalized_domain)) {
      seen.add(norm.normalized_domain);
      candidates.push({
        normalized_domain: norm.normalized_domain,
        original_url: rawUrl,
        source_type: 'seed_html',
      });
    }
  };

  let currentUrl = seedNorm.original_url;
  let finalHtml = '';
  let finalStatus = 0;

  for (let hop = 0; hop < 8; hop++) {
    if (opts?.signal?.aborted) {
      return { candidates, logs };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const resp = await fetchFn(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: combineSignals(controller.signal, opts?.signal),
        headers: {
          'User-Agent': CHROME_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8',
        },
      });
      finalStatus = resp.status;

      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (loc) {
          currentUrl = new URL(loc, currentUrl).toString();
          addUrlCandidate(currentUrl);
          continue;
        }
      }

      const body = await resp.text();
      if (hop < 7 && body.length < 4096) {
        const metaUrl = extractMetaRefreshUrl(body, currentUrl);
        if (metaUrl && metaUrl !== currentUrl) {
          currentUrl = metaUrl;
          addUrlCandidate(currentUrl);
          continue;
        }
      }

      finalHtml = body;
      break;
    } catch (err) {
      if (opts?.signal?.aborted) {
        return { candidates, logs };
      }
      logs.push(`HTML Extractor failed (${currentUrl}): ${err instanceof Error ? err.message : String(err)}`);
      return { candidates, logs };
    } finally {
      clearTimeout(timer);
    }
  }

  // Also ensure the seed domain itself is included if not blacklisted
  const seedFiltered = normalizeCandidate(seedNorm.original_url, blacklistSet);
  if (seedFiltered.ok && !seen.has(seedFiltered.normalized_domain)) {
    seen.add(seedFiltered.normalized_domain);
    candidates.push({
      normalized_domain: seedFiltered.normalized_domain,
      original_url: seedFiltered.original_url,
      source_type: 'seed_html',
    });
  }

  if (finalHtml) {
    const links = extractOutboundLinks(
      finalHtml,
      currentUrl,
      seedNorm.normalized_domain,
      blacklistSet
    );
    for (const link of links) {
      if (!seen.has(link.normalized_domain)) {
        seen.add(link.normalized_domain);
        candidates.push({
          normalized_domain: link.normalized_domain,
          original_url: link.url,
          source_type: 'seed_html',
        });
      }
    }
    logs.push(
      `HTML/Redirect/AMP (HTTP ${finalStatus}): extracted ${candidates.length} outbound domains`
    );
  }

  return { candidates, logs };
}

export function extractCandidatesFromValidatedDomain(
  domain: DomainItem,
  blacklistSet: Set<string>,
  config: DeepPivotConfig
): PivotCandidate[] {
  const candidates: PivotCandidate[] = [];
  const seen = new Set<string>();

  const pushCandidate = (rawUrl: string, sourceType: SourceType) => {
    if (isNoiseRedirectUrl(rawUrl)) return;
    const norm = normalizeCandidate(rawUrl, blacklistSet);
    if (!norm.ok) return;
    if (norm.normalized_domain === domain.normalized_domain) return;
    if (seen.has(norm.normalized_domain)) return;
    seen.add(norm.normalized_domain);
    candidates.push({
      normalized_domain: norm.normalized_domain,
      original_url: rawUrl.startsWith('http') ? rawUrl : norm.original_url,
      source_type: sourceType,
    });
  };

  if (config.expand_redirects) {
    for (const hop of domain.redirect_chain) {
      pushCandidate(hop.url, 'pivot_redirect');
    }
    if (domain.final_url) {
      pushCandidate(domain.final_url, 'pivot_redirect');
    }
  }

  if (domain.health_status === 'alive') {
    const fullScorePass = domain.confidence_score >= config.min_score_to_expand;
    for (const link of domain.outbound_links) {
      if (fullScorePass || (config.expand_priority_links && link.priority)) {
        pushCandidate(link.url, 'pivot_outbound');
      }
    }
  }

  return candidates;
}

export async function runSeedPivotSources(
  seed: string,
  sources: PivotSource[],
  options: {
    apiKey?: string;
    knownIp?: string | null;
    knownTitle?: string | null;
    dedupe?: PivotSessionDedupe;
    osintDelayMs?: number;
    signal?: AbortSignal;
    isRootSeed?: boolean;
  },
  blacklistSet: Set<string>,
  fetchFn: FetchLike = defaultFetch
): Promise<PivotResult> {
  const tasks: Array<Promise<PivotResult>> = [];
  if (sources.includes('crtsh')) {
    tasks.push(
      pivotCrtSh(seed, blacklistSet, fetchFn, {
        dedupe: options.dedupe,
        osintDelayMs: options.osintDelayMs,
        signal: options.signal,
        isRootSeed: options.isRootSeed,
      })
    );
  }
  if (sources.includes('urlscan')) {
    tasks.push(pivotUrlScan(seed, options, blacklistSet, fetchFn));
  }
  if (sources.includes('html')) {
    tasks.push(pivotHtmlAmp(seed, blacklistSet, fetchFn, { signal: options.signal }));
  }

  const settled = await Promise.all(tasks);
  const merged: PivotCandidate[] = [];
  const logs: string[] = [];
  const seen = new Set<string>();

  for (const res of settled) {
    logs.push(...res.logs);
    for (const c of res.candidates) {
      if (!seen.has(c.normalized_domain)) {
        seen.add(c.normalized_domain);
        merged.push(c);
      }
    }
  }

  return { candidates: merged, logs };
}
