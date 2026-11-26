import { describe, expect, it } from 'vitest';
import { DEFAULT_BLACKLIST_DOMAINS } from '../src/config.js';
import { pivotCrtSh, pivotHtmlAmp, pivotUrlScan } from '../src/services/pivoter.js';
import type { FetchLike } from '../src/services/validator.js';

const blacklist = new Set(DEFAULT_BLACKLIST_DOMAINS.map((b) => b.domain));

function headers(map: Record<string, string> = {}) {
  const lower = Object.fromEntries(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (n: string) => lower[n.toLowerCase()] ?? null };
}

describe('pivoter', () => {
  it('scrapes CRT.sh JSON, retries on 502, and deduplicates domains', async () => {
    let calls = 0;
    const fetchFn: FetchLike = async () => {
      calls++;
      if (calls === 1) {
        return { status: 502, headers: headers(), text: async () => 'Bad Gateway' };
      }
      return {
        status: 200,
        headers: headers(),
        text: async () =>
          JSON.stringify([
            { common_name: '*.zeus88.com', name_value: 'zeus88.com\nm.zeus88.com' },
            { common_name: 'zeus88vip.net', name_value: 'zeus88vip.net' },
            { common_name: 'fonts.googleapis.com', name_value: 'fonts.googleapis.com' },
          ]),
      };
    };

    const res = await pivotCrtSh('zeus88', blacklist, fetchFn);
    expect(calls).toBe(2);
    expect(res.candidates.map((c) => c.normalized_domain)).toEqual([
      'zeus88.com',
      'zeus88vip.net',
    ]);
  });

  it('queries URLScan.io including IP mirror discovery and handles 429 rate limits', async () => {
    const requestedUrls: string[] = [];
    const fetchFn: FetchLike = async (url) => {
      requestedUrls.push(url);
      if (url.includes('page.ip')) {
        return {
          status: 200,
          headers: headers(),
          text: async () =>
            JSON.stringify({
              results: [{ page: { domain: 'randomname-xyz99.com', url: 'https://randomname-xyz99.com/' } }],
            }),
        };
      }
      return {
        status: 200,
        headers: headers(),
        text: async () =>
          JSON.stringify({
            results: [{ page: { domain: 'zeus88pro.com', url: 'https://zeus88pro.com/login' } }],
          }),
      };
    };

    const res = await pivotUrlScan(
      'zeus88.com',
      { knownIp: '103.55.10.10' },
      blacklist,
      fetchFn
    );
    expect(requestedUrls).toHaveLength(2);
    expect(decodeURIComponent(requestedUrls[0] ?? '')).not.toContain('domain:*');
    expect(res.candidates.map((c) => c.normalized_domain)).toEqual([
      'zeus88pro.com',
      'randomname-xyz99.com',
    ]);

    const keyHeaders: Array<Record<string, string> | undefined> = [];
    const keyUrls: string[] = [];
    const keyFetch: FetchLike = async (url, init) => {
      keyUrls.push(url);
      keyHeaders.push(init?.headers);
      return {
        status: 403,
        headers: headers(),
        text: async () => 'Forbidden',
      };
    };
    const resKey = await pivotUrlScan('zeus88.com', { apiKey: 'secret-key' }, blacklist, keyFetch);
    expect(decodeURIComponent(keyUrls[0] ?? '')).toContain('domain:*zeus88*');
    expect(keyHeaders[0]?.['API-Key']).toBe('secret-key');
    expect(resKey.logs.some((l) => l.includes('403') && l.includes('API Key'))).toBe(true);

    const rateLimitedFetch: FetchLike = async () => ({
      status: 429,
      headers: headers({ 'X-Rate-Limit-Reset-After': '45' }),
      text: async () => 'Too many requests',
    });
    const res429 = await pivotUrlScan('zeus88', {}, blacklist, rateLimitedFetch);
    expect(res429.logs.some((l) => l.includes('429'))).toBe(true);
  });

  it('extracts outbound AMP/Login/Alternatif domains from HTML and redirects', async () => {
    const fetchFn: FetchLike = async (url) => {
      if (url === 'https://seed88.com') {
        return {
          status: 302,
          headers: headers({ location: 'https://landing-seed88.com/' }),
          text: async () => '',
        };
      }
      return {
        status: 200,
        headers: headers(),
        text: async () => `
          <html>
            <head>
              <link rel="amphtml" href="https://amp-seed88.pages.dev/" />
              <link rel="stylesheet" href="https://assets.seed88cdn.com/main.css" />
            </head>
            <body>
              <a href="https://daftar-baru88.com/register">Daftar</a>
              <a href="https://t.me/channeljudol">Telegram</a>
            </body>
          </html>
        `,
      };
    };

    const res = await pivotHtmlAmp('seed88.com', blacklist, fetchFn);
    const domains = res.candidates.map((c) => c.normalized_domain);
    expect(domains).toContain('landing-seed88.com');
    expect(domains).toContain('amp-seed88.pages.dev');
    expect(domains).toContain('daftar-baru88.com');
    expect(domains).not.toContain('t.me');
    expect(domains).not.toContain('seed88cdn.com');
  });
});
