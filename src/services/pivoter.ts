import { Agent, fetch as undiciFetch } from 'undici';
import { CHROME_USER_AGENT, KNOWN_CDN_IPS_PREFIXES } from '../config.js';
import type { PivotSource, SourceType } from '../types.js';
import { normalizeCandidate } from './normalizer.js';
import { extractOutboundLinks, type FetchLike } from './validator.js';

export interface PivotCandidate {
  normalized_domain: string;
  original_url: string;
  source_type: SourceType;
}

export interface PivotResult {
  candidates: PivotCandidate[];
  logs: string[];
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

function isSharedCdnIp(ip: string | null | undefined): boolean {
  if (!ip) return true;
  return KNOWN_CDN_IPS_PREFIXES.some((prefix) => ip.startsWith(prefix));
}

function extractBrandKeyword(seed: string): string {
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
  fetchFn: FetchLike = defaultFetch
): Promise<PivotResult> {
  const logs: string[] = [];
  const candidates: PivotCandidate[] = [];
  const seen = new Set<string>();
  const queryTerm = extractBrandKeyword(seed);
  if (!queryTerm || queryTerm.length < 3) {
    return { candidates: [], logs: ['CRT.sh skipped: keyword must be at least 3 characters'] };
  }

  const url = `https://crt.sh/?q=${encodeURIComponent(`%${queryTerm}%`)}&output=json`;
  let body = '';
  let lastStatus = 0;

  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const resp = await fetchFn(url, {
        method: 'GET',
        signal: controller.signal,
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
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      logs.push(`CRT.sh HTTP ${resp.status}`);
      return { candidates, logs };
    } catch (err) {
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
  options: { apiKey?: string; knownIp?: string | null; knownTitle?: string | null },
  blacklistSet: Set<string>,
  fetchFn: FetchLike = defaultFetch
): Promise<PivotResult> {
  const logs: string[] = [];
  const candidates: PivotCandidate[] = [];
  const seen = new Set<string>();
  const brand = extractBrandKeyword(seed);
  const hasApiKey = Boolean(options.apiKey && options.apiKey.trim());

  const queries: string[] = [];
  if (seed.includes('.')) {
    const cleanDomain = seed.replace(/^https?:\/\//i, '').split('/')[0] ?? seed;
    queries.push(
      hasApiKey
        ? `domain:*${brand}* OR page.domain:${cleanDomain}`
        : `page.domain:${cleanDomain} OR domain:${cleanDomain}`
    );
  } else if (brand) {
    queries.push(
      hasApiKey ? `domain:*${brand}* OR page.title:"${brand}"` : `page.title:"${brand}"`
    );
  }

  if (options.knownIp && !isSharedCdnIp(options.knownIp)) {
    queries.push(`page.ip:${options.knownIp}`);
  }
  if (options.knownTitle && options.knownTitle.trim().length >= 8) {
    const safeTitle = options.knownTitle.replace(/["\\]/g, '').slice(0, 60);
    queries.push(`page.title:"${safeTitle}"`);
  }

  const headers: Record<string, string> = {
    'User-Agent': CHROME_USER_AGENT,
    Accept: 'application/json',
  };
  if (hasApiKey && options.apiKey) {
    headers['API-Key'] = options.apiKey.trim();
  }

  for (const q of queries.slice(0, 2)) {
    const url = `https://urlscan.io/api/v1/search/?q=${encodeURIComponent(q)}&size=100`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const resp = await fetchFn(url, {
        method: 'GET',
        signal: controller.signal,
        headers,
      });

      if (resp.status === 429) {
        const resetAfter = resp.headers.get('X-Rate-Limit-Reset-After') ?? '60';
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
  fetchFn: FetchLike = defaultFetch
): Promise<PivotResult> {
  const logs: string[] = [];
  const candidates: PivotCandidate[] = [];
  const seen = new Set<string>();

  const seedNorm = normalizeCandidate(seed, new Set());
  if (!seedNorm.ok) {
    return { candidates: [], logs: ['HTML/AMP Extractor skipped: seed is not a URL or domain'] };
  }

  let currentUrl = seedNorm.original_url;
  let finalHtml = '';
  let finalStatus = 0;

  for (let hop = 0; hop < 8; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const resp = await fetchFn(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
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
          const hopNorm = normalizeCandidate(currentUrl, blacklistSet);
          if (hopNorm.ok && !seen.has(hopNorm.normalized_domain)) {
            seen.add(hopNorm.normalized_domain);
            candidates.push({
              normalized_domain: hopNorm.normalized_domain,
              original_url: currentUrl,
              source_type: 'seed_html',
            });
          }
          continue;
        }
      }

      finalHtml = await resp.text();
      break;
    } catch (err) {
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

export async function runSeedPivotSources(
  seed: string,
  sources: PivotSource[],
  options: { apiKey?: string; knownIp?: string | null; knownTitle?: string | null },
  blacklistSet: Set<string>,
  fetchFn: FetchLike = defaultFetch
): Promise<PivotResult> {
  const tasks: Array<Promise<PivotResult>> = [];
  if (sources.includes('crtsh')) {
    tasks.push(pivotCrtSh(seed, blacklistSet, fetchFn));
  }
  if (sources.includes('urlscan')) {
    tasks.push(pivotUrlScan(seed, options, blacklistSet, fetchFn));
  }
  if (sources.includes('html')) {
    tasks.push(pivotHtmlAmp(seed, blacklistSet, fetchFn));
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
