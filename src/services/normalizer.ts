import { parse } from 'tldts';
import { ASSET_EXTENSIONS } from '../config.js';

export type NormalizeRejectReason = 'invalid' | 'asset' | 'blacklisted' | 'private_ip';

export type NormalizeResult =
  | { ok: true; normalized_domain: string; original_url: string; hostname: string }
  | { ok: false; reason: NormalizeRejectReason };

const URL_IN_TEXT_REGEX =
  /(?:https?:\/\/[^\s"'<>()[\]{},;]+)|(?:(?<![a-zA-Z0-9_-])(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,24}(?:\/[^\s"'<>()[\]{},;]*)?)/gi;

function hasAssetExtension(inputUrl: string): boolean {
  const withoutHash = inputUrl.split('#')[0] ?? '';
  const withoutQuery = withoutHash.split('?')[0] ?? '';
  const lower = withoutQuery.toLowerCase().trim();
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx === -1) return false;
  const ext = lower.slice(dotIdx);
  if (!ASSET_EXTENSIONS.has(ext)) return false;

  // Allow bare domain-like inputs only if they are actual TLDs like .zip? No, .txt/.zip/.json are never judol web domains in asset links
  // Specifically check if there is a path segment or if extension is a known non-TLD asset extension
  if (lower.includes('/')) {
    const afterHost = lower.replace(/^https?:\/\//, '').split('/').slice(1).join('/');
    if (afterHost.length > 0) return true;
  }
  return ASSET_EXTENSIONS.has(ext);
}

function isBlacklistedHost(hostname: string, domain: string, blacklistSet: Set<string>): boolean {
  const h = hostname.toLowerCase();
  const d = domain.toLowerCase();
  if (blacklistSet.has(h) || blacklistSet.has(d)) return true;
  const parts = h.split('.');
  for (let i = 1; i < parts.length - 1; i++) {
    const suffix = parts.slice(i).join('.');
    if (blacklistSet.has(suffix)) return true;
  }
  return false;
}

export function normalizeCandidate(
  rawInput: string,
  blacklistSet: Set<string> = new Set()
): NormalizeResult {
  let trimmed = rawInput.trim().replace(/^["'`(<[]+|[>"'`)\],;]+$/g, '');
  if (!trimmed || trimmed.length > 2048) {
    return { ok: false, reason: 'invalid' };
  }
  if (/^(mailto:|javascript:|tel:|data:|sms:|whatsapp:)/i.test(trimmed)) {
    return { ok: false, reason: 'invalid' };
  }

  // Strip wildcard prefix from CRT.sh entries like *.domain.com
  trimmed = trimmed.replace(/^\*\./, '');
  if (trimmed.includes('*')) {
    return { ok: false, reason: 'invalid' };
  }

  if (hasAssetExtension(trimmed)) {
    return { ok: false, reason: 'asset' };
  }

  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let hostnameRaw = '';
  try {
    const u = new URL(withScheme);
    hostnameRaw = u.hostname.toLowerCase();
  } catch {
    return { ok: false, reason: 'invalid' };
  }

  if (
    !hostnameRaw ||
    hostnameRaw === 'localhost' ||
    hostnameRaw.endsWith('.localhost') ||
    hostnameRaw.endsWith('.local') ||
    hostnameRaw.endsWith('.internal') ||
    hostnameRaw.endsWith('.arpa')
  ) {
    return { ok: false, reason: 'private_ip' };
  }

  const parsed = parse(withScheme, { allowPrivateDomains: true });
  if (parsed.isIp) {
    return { ok: false, reason: 'private_ip' };
  }

  if (!parsed.domain || !parsed.publicSuffix || !parsed.hostname) {
    return { ok: false, reason: 'invalid' };
  }

  const normalizedDomain = parsed.domain.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();

  if (isBlacklistedHost(hostname, normalizedDomain, blacklistSet)) {
    return { ok: false, reason: 'blacklisted' };
  }

  return {
    ok: true,
    normalized_domain: normalizedDomain,
    original_url: withScheme,
    hostname,
  };
}

export function extractUrlsFromText(rawText: string): string[] {
  const seen = new Set<string>();
  const results: string[] = [];

  // Handle line-based & messy text extraction
  const matches = rawText.match(URL_IN_TEXT_REGEX) ?? [];
  for (const m of matches) {
    const cleaned = m.trim().replace(/[.,;:!?)\]]+$/, '');
    if (!cleaned || cleaned.includes('@')) continue;
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      results.push(cleaned);
    }
  }
  return results;
}

export function formatCopyUrl(normalizedDomain: string, copyFormat: 'https' | 'bare'): string {
  if (copyFormat === 'bare') {
    return normalizedDomain;
  }
  return `https://${normalizedDomain}`;
}
