import { Resolver } from 'node:dns/promises';
import { parse } from 'tldts';
import { APP_VERSION, ISP_SINKHOLE_IPS } from '../config.js';
import type { DatabaseAdapter } from '../db.js';

export interface DnsBlockCheckResult {
  blocked: boolean;
  reason: string | null;
  resolved_ips: string[];
}

export type DnsLookupFn = (
  domain: string,
  dnsServer: string
) => Promise<{ ips: string[]; cnames: string[] }>;

const BLOCK_CNAME_MARKERS = [
  'internetpositif',
  'trustpositif',
  'lamanlabuh',
  'blockpage',
  'nawala',
  'mercusuar',
  'aduankonten',
];

async function defaultDnsLookup(
  domain: string,
  dnsServer: string
): Promise<{ ips: string[]; cnames: string[] }> {
  const resolver = new Resolver();
  resolver.setServers([dnsServer]);

  const [ipsRes, cnameRes] = await Promise.allSettled([
    resolver.resolve4(domain),
    resolver.resolveCname(domain),
  ]);

  return {
    ips: ipsRes.status === 'fulfilled' ? ipsRes.value : [],
    cnames: cnameRes.status === 'fulfilled' ? cnameRes.value : [],
  };
}

export class TrustPositifService {
  private blockedSet: Set<string>;
  private db: DatabaseAdapter;

  constructor(db: DatabaseAdapter) {
    this.db = db;
    this.blockedSet = new Set();
  }

  async init(): Promise<void> {
    this.blockedSet = await this.db.loadTrustPositifSet();
  }

  async setDb(db: DatabaseAdapter): Promise<void> {
    this.db = db;
    await this.refreshFromDb();
  }

  async refreshFromDb(): Promise<void> {
    this.blockedSet = await this.db.loadTrustPositifSet();
  }

  getCount(): number {
    return this.blockedSet.size;
  }

  isLocallyBlocked(domain: string): boolean {
    const clean = domain.toLowerCase().trim();
    if (this.blockedSet.has(clean)) return true;
    const parsed = parse(clean, { allowPrivateDomains: true });
    if (parsed.domain && this.blockedSet.has(parsed.domain.toLowerCase())) {
      return true;
    }
    return false;
  }

  async checkIndonesianDns(
    domain: string,
    dnsServer: string,
    timeoutMs = 2500,
    lookupFn: DnsLookupFn = defaultDnsLookup
  ): Promise<DnsBlockCheckResult> {
    if (!dnsServer.trim()) {
      return { blocked: false, reason: null, resolved_ips: [] };
    }

    try {
      const result = await Promise.race([
        lookupFn(domain, dnsServer.trim()),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
      ]);

      if (!result) {
        return { blocked: false, reason: null, resolved_ips: [] };
      }

      for (const cname of result.cnames) {
        const lower = cname.toLowerCase();
        if (BLOCK_CNAME_MARKERS.some((marker) => lower.includes(marker))) {
          return {
            blocked: true,
            reason: `DNS filter CNAME redirect: ${cname}`,
            resolved_ips: result.ips,
          };
        }
      }

      for (const ip of result.ips) {
        if (ISP_SINKHOLE_IPS.has(ip)) {
          return {
            blocked: true,
            reason: `DNS filter sinkhole IP (${dnsServer}): ${ip}`,
            resolved_ips: result.ips,
          };
        }
      }

      return { blocked: false, reason: null, resolved_ips: result.ips };
    } catch {
      return { blocked: false, reason: null, resolved_ips: [] };
    }
  }

  async syncBlocklist(
    sourceUrl: string,
    fetchFn: typeof fetch = fetch
  ): Promise<{ count: number; synced_at: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const resp = await fetchFn(sourceUrl, {
        signal: controller.signal,
        headers: { 'User-Agent': `URLScanner/${APP_VERSION}` },
      });
      if (!resp.ok) {
        throw new Error(`TrustPositif sync HTTP ${resp.status}`);
      }
      const text = await resp.text();
      const domains = parseBlocklistText(text);
      const count = await this.db.replaceTrustPositifBlocklist(domains);
      const syncedAt = new Date().toISOString();
      await this.db.setSettings({
        trustpositif_source_url: sourceUrl,
        trustpositif_last_sync: syncedAt,
      });
      await this.refreshFromDb();
      return { count, synced_at: syncedAt };
    } finally {
      clearTimeout(timer);
    }
  }
}

export function parseBlocklistText(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const lines = raw.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';') || trimmed.startsWith('!')) {
      continue;
    }
    // Support plain domain, hosts format ("0.0.0.0 domain.com"), or RPZ ("domain.com CNAME .")
    const parts = trimmed.split(/\s+/);
    let candidate = parts[0] ?? '';
    if ((candidate === '0.0.0.0' || candidate === '127.0.0.1') && parts[1]) {
      candidate = parts[1];
    }
    candidate = candidate.toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
    if (/^[a-z0-9.-]+\.[a-z]{2,24}$/.test(candidate) && !seen.has(candidate)) {
      seen.add(candidate);
      out.push(candidate);
    }
  }
  return out;
}
