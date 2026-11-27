import dns from 'node:dns/promises';
import * as cheerio from 'cheerio';
import { Agent, fetch as undiciFetch } from 'undici';
import {
  CF_CHALLENGE_PATTERNS,
  CHROME_USER_AGENT,
  ISP_BLOCK_TEXT_PATTERNS,
  ISP_BLOCK_URL_PATTERNS,
  ISP_SINKHOLE_IPS,
  PARKING_TEXT_PATTERNS,
  PARKING_URL_PATTERNS,
} from '../config.js';
import type {
  DomainItem,
  HealthStatus,
  KeywordRow,
  MatchedKeyword,
  OutboundLink,
  RedirectHop,
  SettingsMap,
} from '../types.js';
import { extractUrlsFromText, normalizeCandidate } from './normalizer.js';
import { scoreHtml } from './scorer.js';
import type { TrustPositifService } from './trustpositif.js';

const insecureAgent = new Agent({
  connect: {
    rejectUnauthorized: false,
  },
});

export interface HttpResponseLike {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    redirect?: 'manual' | 'follow';
    signal?: AbortSignal;
  }
) => Promise<HttpResponseLike>;

export type IpResolveFn = (hostname: string) => Promise<string | null>;

export interface ValidationResult {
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

export interface ValidatorDeps {
  settings: SettingsMap;
  keywords: KeywordRow[];
  blacklistSet: Set<string>;
  trustPositif: TrustPositifService;
  fetchFn?: FetchLike;
  resolveIpFn?: IpResolveFn;
  dnsLookupFn?: Parameters<TrustPositifService['checkIndonesianDns']>[3];
}

const PRIORITY_CTA_REGEX = /(login|daftar|register|alternatif|rtp|amp|masuk|main|bonus|slot)/i;

async function defaultFetch(
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    redirect?: 'manual' | 'follow';
    signal?: AbortSignal;
  }
): Promise<HttpResponseLike> {
  return undiciFetch(url, {
    ...init,
    dispatcher: insecureAgent,
  }) as unknown as Promise<HttpResponseLike>;
}

async function defaultResolveIp(hostname: string): Promise<string | null> {
  try {
    const res = await dns.lookup(hostname, { family: 4 });
    return res.address;
  } catch {
    return null;
  }
}

function detectIspBlock(finalUrl: string, title: string, bodyLower: string, ip: string | null): string | null {
  const urlLower = finalUrl.toLowerCase();
  for (const pat of ISP_BLOCK_URL_PATTERNS) {
    if (urlLower.includes(pat)) {
      return `Redirect ke halaman blokir ISP/Komdigi (${pat})`;
    }
  }
  if (ip && ISP_SINKHOLE_IPS.has(ip)) {
    return `IP sinkhole ISP terdeteksi (${ip})`;
  }
  const combined = `${title.toLowerCase()} ${bodyLower}`;
  for (const pat of ISP_BLOCK_TEXT_PATTERNS) {
    if (combined.includes(pat)) {
      return `Konten halaman blokir Komdigi/ISP (${pat})`;
    }
  }
  return null;
}

function detectCloudflareChallenge(
  status: number,
  headers: { get(name: string): string | null },
  bodyLower: string,
  titleLower: string
): string | null {
  const cfMitigated = headers.get('cf-mitigated')?.toLowerCase() ?? '';
  if (cfMitigated.includes('challenge')) {
    return 'Cloudflare challenge header (cf-mitigated) — Perlu Cek Manual';
  }
  if (status === 403 || status === 503 || status === 429) {
    const combined = `${titleLower} ${bodyLower}`;
    for (const pat of CF_CHALLENGE_PATTERNS) {
      if (combined.includes(pat)) {
        return `Proteksi bot/Cloudflare (${status}: ${pat}) — Perlu Cek Manual`;
      }
    }
  }
  return null;
}

function detectParking(finalUrl: string, titleLower: string, bodyLower: string): string | null {
  const urlLower = finalUrl.toLowerCase();
  for (const pat of PARKING_URL_PATTERNS) {
    if (urlLower.includes(pat)) {
      return `Halaman parkir domain (${pat})`;
    }
  }
  const combined = `${titleLower} ${bodyLower}`;
  for (const pat of PARKING_TEXT_PATTERNS) {
    if (combined.includes(pat)) {
      return `Sinyal halaman parkir (${pat})`;
    }
  }
  return null;
}

export function extractMetaRefreshUrl(html: string, baseUrl: string): string | null {
  const $ = cheerio.load(html);
  const content = $('meta[http-equiv="refresh" i]').attr('content');
  if (!content) return null;
  const match = content.match(/url\s*=\s*['"]?([^'";\s]+)['"]?/i);
  if (!match?.[1]) return null;
  try {
    return new URL(match[1], baseUrl).toString();
  } catch {
    return null;
  }
}

export function extractOutboundLinks(
  html: string,
  baseUrl: string,
  currentNormalizedDomain: string,
  blacklistSet: Set<string>
): OutboundLink[] {
  const $ = cheerio.load(html);
  const byDomain = new Map<string, OutboundLink>();

  const addCandidate = (rawHref: string, label: string, forcedPriority = false) => {
    if (!rawHref) return;
    let absUrl = rawHref.trim();
    if (/^(mailto:|javascript:|tel:|#|data:)/i.test(absUrl)) return;
    try {
      absUrl = new URL(absUrl, baseUrl).toString();
    } catch {
      return;
    }

    const norm = normalizeCandidate(absUrl, blacklistSet);
    if (!norm.ok) return;
    if (norm.normalized_domain === currentNormalizedDomain) return;

    const cleanLabel = label.replace(/\s+/g, ' ').trim().slice(0, 60) || norm.normalized_domain;
    const isPriority = forcedPriority || PRIORITY_CTA_REGEX.test(`${cleanLabel} ${absUrl}`);
    const existing = byDomain.get(norm.normalized_domain);
    if (!existing || (!existing.priority && isPriority)) {
      byDomain.set(norm.normalized_domain, {
        url: absUrl,
        normalized_domain: norm.normalized_domain,
        label: cleanLabel,
        priority: isPriority,
      });
    }
  };

  $('link[rel="amphtml"], link[rel="canonical"]').each((_, el) => {
    const href = $(el).attr('href');
    const rel = $(el).attr('rel') ?? 'link';
    if (href) addCandidate(href, rel, rel.includes('amphtml'));
  });

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    const text = $(el).text().trim() || $(el).attr('title') || '';
    if (href) addCandidate(href, text);
  });

  $('iframe[src]').each((_, el) => {
    const src = $(el).attr('src');
    if (src) addCandidate(src, 'iframe');
  });

  $('[onclick]').each((_, el) => {
    const onclick = $(el).attr('onclick') ?? '';
    const urls = extractUrlsFromText(onclick);
    for (const u of urls) {
      addCandidate(u, $(el).text().trim() || 'onclick', true);
    }
  });

  // Regex fallback for embedded redirect/button URLs inside inline scripts
  const inlineUrls = extractUrlsFromText(html);
  for (const u of inlineUrls) {
    if (/^https?:\/\//i.test(u)) {
      addCandidate(u, 'html-regex', false);
    }
  }

  return Array.from(byDomain.values()).sort((a, b) => Number(b.priority) - Number(a.priority));
}

async function fetchWithRedirects(
  startUrl: string,
  timeoutMs: number,
  fetchFn: FetchLike
): Promise<{
  finalUrl: string;
  status: number;
  headers: { get(name: string): string | null };
  body: string;
  chain: RedirectHop[];
}> {
  const chain: RedirectHop[] = [];
  let currentUrl = startUrl;

  for (let hop = 0; hop < 8; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetchFn(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': CHROME_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
        },
      });
      chain.push({ url: currentUrl, status_code: resp.status });

      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (loc) {
          currentUrl = new URL(loc, currentUrl).toString();
          continue;
        }
      }

      const body = await resp.text();
      // Check HTML meta-refresh once if small stub
      if (hop < 7 && body.length < 4096) {
        const metaUrl = extractMetaRefreshUrl(body, currentUrl);
        if (metaUrl && metaUrl !== currentUrl) {
          currentUrl = metaUrl;
          continue;
        }
      }

      return {
        finalUrl: currentUrl,
        status: resp.status,
        headers: resp.headers,
        body,
        chain,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error('Too many redirects');
}

export async function validateDomain(
  domain: Pick<DomainItem, 'normalized_domain' | 'original_url'>,
  deps: ValidatorDeps
): Promise<ValidationResult> {
  const fetchFn = deps.fetchFn ?? defaultFetch;
  const resolveIpFn = deps.resolveIpFn ?? defaultResolveIp;

  // Layer 1: Local TrustPositif blocklist + optional Indonesian DNS filter check
  if (deps.trustPositif.isLocallyBlocked(domain.normalized_domain)) {
    return {
      health_status: 'blocked_trustpositif',
      final_url: null,
      redirect_chain: [],
      outbound_links: [],
      http_status: null,
      ip_address: null,
      page_title: null,
      meta_description: null,
      confidence_score: 0,
      matched_keywords: [],
      detection_notes: 'Terdaftar di blocklist TrustPositif lokal',
      trustpositif_blocked: true,
    };
  }

  if (deps.settings.dns_check_enabled) {
    const dnsCheck = await deps.trustPositif.checkIndonesianDns(
      domain.normalized_domain,
      deps.settings.dns_filter_server,
      2500,
      deps.dnsLookupFn
    );
    if (dnsCheck.blocked) {
      return {
        health_status: 'blocked_trustpositif',
        final_url: null,
        redirect_chain: [],
        outbound_links: [],
        http_status: null,
        ip_address: dnsCheck.resolved_ips[0] ?? null,
        page_title: null,
        meta_description: null,
        confidence_score: 0,
        matched_keywords: [],
        detection_notes: dnsCheck.reason,
        trustpositif_blocked: true,
      };
    }
  }

  const targetHost = new URL(
    domain.original_url.startsWith('http') ? domain.original_url : `https://${domain.normalized_domain}`
  ).hostname;
  const ipAddress = await resolveIpFn(targetHost);

  // Layer 2: HTTP fetch (try original_url/https, fallback to http)
  const primaryUrl = domain.original_url.startsWith('http')
    ? domain.original_url
    : `https://${domain.normalized_domain}`;
  const fallbackUrl = primaryUrl.replace(/^https:\/\//i, 'http://');

  let response: Awaited<ReturnType<typeof fetchWithRedirects>> | null = null;
  let lastError: string | null = null;

  for (const candidateUrl of primaryUrl === fallbackUrl ? [primaryUrl] : [primaryUrl, fallbackUrl]) {
    try {
      response = await fetchWithRedirects(candidateUrl, deps.settings.timeout_ms, fetchFn);
      break;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  if (!response) {
    return {
      health_status: 'dead',
      final_url: null,
      redirect_chain: [],
      outbound_links: [],
      http_status: null,
      ip_address: ipAddress,
      page_title: null,
      meta_description: null,
      confidence_score: 0,
      matched_keywords: [],
      detection_notes: lastError ? `Koneksi gagal: ${lastError}` : 'Domain tidak merespon',
      trustpositif_blocked: false,
    };
  }

  const $ = cheerio.load(response.body);
  const titleText = $('title').first().text().trim();
  const titleLower = titleText.toLowerCase();
  const bodyLower = response.body.slice(0, 40000).toLowerCase();

  // Check ISP / Komdigi block page
  const ispBlock = detectIspBlock(response.finalUrl, titleText, bodyLower, ipAddress);
  if (ispBlock) {
    return {
      health_status: 'blocked_isp',
      final_url: response.finalUrl,
      redirect_chain: response.chain,
      outbound_links: [],
      http_status: response.status,
      ip_address: ipAddress,
      page_title: titleText || null,
      meta_description: null,
      confidence_score: 0,
      matched_keywords: [],
      detection_notes: ispBlock,
      trustpositif_blocked: true,
    };
  }

  // Check Cloudflare / anti-bot challenge (do NOT bypass)
  const cfChallenge = detectCloudflareChallenge(response.status, response.headers, bodyLower, titleLower);
  if (cfChallenge) {
    return {
      health_status: 'cf_challenge',
      final_url: response.finalUrl,
      redirect_chain: response.chain,
      outbound_links: [],
      http_status: response.status,
      ip_address: ipAddress,
      page_title: titleText || null,
      meta_description: null,
      confidence_score: 0,
      matched_keywords: [],
      detection_notes: cfChallenge,
      trustpositif_blocked: false,
    };
  }

  // Check dead HTTP status
  if (response.status === 404 || response.status === 410 || response.status >= 500) {
    return {
      health_status: 'dead',
      final_url: response.finalUrl,
      redirect_chain: response.chain,
      outbound_links: [],
      http_status: response.status,
      ip_address: ipAddress,
      page_title: titleText || null,
      meta_description: null,
      confidence_score: 0,
      matched_keywords: [],
      detection_notes: `HTTP status ${response.status}`,
      trustpositif_blocked: false,
    };
  }

  // Check parked domain
  const parking = detectParking(response.finalUrl, titleLower, bodyLower);
  if (parking) {
    return {
      health_status: 'parked',
      final_url: response.finalUrl,
      redirect_chain: response.chain,
      outbound_links: [],
      http_status: response.status,
      ip_address: ipAddress,
      page_title: titleText || null,
      meta_description: null,
      confidence_score: 0,
      matched_keywords: [],
      detection_notes: parking,
      trustpositif_blocked: false,
    };
  }

  // Alive! Score content and extract outbound links
  const scored = scoreHtml(
    response.body,
    domain.normalized_domain,
    response.finalUrl,
    deps.keywords
  );
  const outboundLinks = extractOutboundLinks(
    response.body,
    response.finalUrl,
    domain.normalized_domain,
    deps.blacklistSet
  );

  return {
    health_status: 'alive',
    final_url: response.finalUrl,
    redirect_chain: response.chain,
    outbound_links: outboundLinks,
    http_status: response.status,
    ip_address: ipAddress,
    page_title: scored.title,
    meta_description: scored.meta_description,
    confidence_score: scored.confidence_score,
    matched_keywords: scored.matched_keywords,
    detection_notes: scored.signals.length > 0 ? `Sinyal: ${scored.signals.join(', ')}` : null,
    trustpositif_blocked: false,
  };
}
