import { describe, expect, it } from 'vitest';
import { DEFAULT_BLACKLIST_DOMAINS, DEFAULT_KEYWORDS } from '../src/config.js';
import { AppDatabase } from '../src/db.js';
import { TrustPositifService } from '../src/services/trustpositif.js';
import { validateDomain, type FetchLike } from '../src/services/validator.js';
import type { KeywordRow } from '../src/types.js';

function makeHeaders(map: Record<string, string> = {}) {
  const lower = Object.fromEntries(
    Object.entries(map).map(([k, v]) => [k.toLowerCase(), v])
  );
  return {
    get(name: string) {
      return lower[name.toLowerCase()] ?? null;
    },
  };
}

async function makeDeps(
  db: AppDatabase,
  fetchFn: FetchLike,
  dnsLookupFn?: TrustPositifService['checkIndonesianDns'] extends (...args: infer A) => unknown
    ? A[3]
    : never
) {
  const settings = await db.getSettings();
  const keywords: KeywordRow[] = DEFAULT_KEYWORDS.map((k, i) => ({
    id: i + 1,
    term: k.term,
    category: k.category,
    weight: k.weight,
    enabled: 1,
  }));
  const blacklistSet = new Set(DEFAULT_BLACKLIST_DOMAINS.map((b) => b.domain));
  const trustPositif = new TrustPositifService(db);
  await trustPositif.init();

  return {
    settings,
    keywords,
    blacklistSet,
    trustPositif,
    fetchFn,
    resolveIpFn: async () => '103.15.10.20',
    dnsLookupFn: dnsLookupFn ?? (async () => ({ ips: ['103.15.10.20'], cnames: [] })),
  };
}

describe('validator', () => {
  it('traces 301->302->200 redirects, scores alive judol site, and filters outbound links', async () => {
    const db = new AppDatabase(':memory:');
    const fetchFn: FetchLike = async (url) => {
      if (url === 'https://redirectslot.com') {
        return {
          status: 301,
          headers: makeHeaders({ location: 'https://m.redirectslot.com/go' }),
          text: async () => '',
        };
      }
      if (url === 'https://m.redirectslot.com/go') {
        return {
          status: 302,
          headers: makeHeaders({ location: 'https://finalgacor88.com/' }),
          text: async () => '',
        };
      }
      return {
        status: 200,
        headers: makeHeaders({ 'content-type': 'text/html' }),
        text: async () => `
          <html>
            <head>
              <title>FinalGacor88 Slot Gacor &amp; RTP Live</title>
              <link rel="amphtml" href="https://amp-finalgacor.pages.dev/">
            </head>
            <body>
              <a href="https://login.altgacor99.com/masuk">Login Sekarang</a>
              <a href="https://facebook.com/official">Facebook</a>
              <script src="https://cdn.jsdelivr.net/npm/app.js"></script>
              <img src="https://othercdn.com/banner.png" />
            </body>
          </html>
        `,
      };
    };

    const res = await validateDomain(
      { normalized_domain: 'redirectslot.com', original_url: 'https://redirectslot.com' },
      await makeDeps(db, fetchFn)
    );

    expect(res.health_status).toBe('alive');
    expect(res.final_url).toBe('https://finalgacor88.com/');
    expect(res.redirect_chain).toHaveLength(3);
    expect(res.confidence_score).toBeGreaterThanOrEqual(70);
    const outDomains = res.outbound_links.map((l) => l.normalized_domain);
    expect(outDomains).toContain('amp-finalgacor.pages.dev');
    expect(outDomains).toContain('altgacor99.com');
    expect(outDomains).not.toContain('facebook.com');
    expect(outDomains).not.toContain('jsdelivr.net');
    expect(outDomains).not.toContain('othercdn.com');
    await db.close();
  });

  it('marks Cloudflare challenge as cf_challenge without bypassing', async () => {
    const db = new AppDatabase(':memory:');
    const fetchFn: FetchLike = async () => ({
      status: 403,
      headers: makeHeaders({ 'cf-mitigated': 'challenge' }),
      text: async () => '<title>Just a moment...</title>',
    });

    const res = await validateDomain(
      { normalized_domain: 'protectedslot.com', original_url: 'https://protectedslot.com' },
      await makeDeps(db, fetchFn)
    );
    expect(res.health_status).toBe('cf_challenge');
    await db.close();
  });

  it('detects parked domains', async () => {
    const db = new AppDatabase(':memory:');
    const fetchFn: FetchLike = async () => ({
      status: 200,
      headers: makeHeaders(),
      text: async () =>
        '<html><title>Buy this domain</title><body>This domain is for sale via Sedo Domain Parking.</body></html>',
    });

    const res = await validateDomain(
      { normalized_domain: 'parked88.com', original_url: 'https://parked88.com' },
      await makeDeps(db, fetchFn)
    );
    expect(res.health_status).toBe('parked');
    await db.close();
  });

  it('detects ISP block pages', async () => {
    const db = new AppDatabase(':memory:');
    const fetchFn: FetchLike = async (url) => {
      if (url.startsWith('https://blockedbyisp.com')) {
        return {
          status: 302,
          headers: makeHeaders({ location: 'https://trustpositif.komdigi.go.id/' }),
          text: async () => '',
        };
      }
      return {
        status: 200,
        headers: makeHeaders(),
        text: async () => '<title>Situs Ini Diblokir</title>',
      };
    };

    const res = await validateDomain(
      { normalized_domain: 'blockedbyisp.com', original_url: 'https://blockedbyisp.com' },
      await makeDeps(db, fetchFn)
    );
    expect(res.health_status).toBe('blocked_isp');
    expect(res.trustpositif_blocked).toBe(true);
    await db.close();
  });

  it('detects local TrustPositif blocklist and Indonesian DNS sinkhole', async () => {
    const db = new AppDatabase(':memory:');
    await db.replaceTrustPositifBlocklist(['sudahdiblokir.com']);

    const fetchFn: FetchLike = async () => {
      throw new Error('Should not fetch HTTP when locally blocked');
    };

    const resLocal = await validateDomain(
      { normalized_domain: 'sudahdiblokir.com', original_url: 'https://sudahdiblokir.com' },
      await makeDeps(db, fetchFn)
    );
    expect(resLocal.health_status).toBe('blocked_trustpositif');

    const resDns = await validateDomain(
      { normalized_domain: 'dnssinkhole.com', original_url: 'https://dnssinkhole.com' },
      await makeDeps(db, fetchFn, async () => ({ ips: ['36.86.63.185'], cnames: [] }))
    );
    expect(resDns.health_status).toBe('blocked_trustpositif');
    await db.close();
  });

  it('detects dead domains on HTTP 404 or connection failure', async () => {
    const db = new AppDatabase(':memory:');
    const fetch404: FetchLike = async () => ({
      status: 404,
      headers: makeHeaders(),
      text: async () => 'Not Found',
    });

    const res404 = await validateDomain(
      { normalized_domain: 'gone404.com', original_url: 'https://gone404.com' },
      await makeDeps(db, fetch404)
    );
    expect(res404.health_status).toBe('dead');

    const fetchErr: FetchLike = async () => {
      throw new Error('ECONNREFUSED');
    };
    const resErr = await validateDomain(
      { normalized_domain: 'downsite.com', original_url: 'https://downsite.com' },
      await makeDeps(db, fetchErr)
    );
    expect(resErr.health_status).toBe('dead');
    await db.close();
  });
});
