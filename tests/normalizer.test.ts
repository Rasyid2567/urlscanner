import { describe, expect, it } from 'vitest';
import { DEFAULT_BLACKLIST_DOMAINS } from '../src/config.js';
import {
  extractUrlsFromText,
  formatCopyUrl,
  normalizeCandidate,
} from '../src/services/normalizer.js';

const blacklist = new Set(DEFAULT_BLACKLIST_DOMAINS.map((b) => b.domain));

describe('normalizer', () => {
  it('normalizes regular domains and strips www/subdomains/paths/query', () => {
    const res = normalizeCandidate('https://www.m.zeus88.com/login?ref=promo#top', blacklist);
    expect(res).toEqual({
      ok: true,
      normalized_domain: 'zeus88.com',
      original_url: 'https://www.m.zeus88.com/login?ref=promo#top',
      hostname: 'www.m.zeus88.com',
    });
  });

  it('handles multi-part ccTLD like .co.id correctly', () => {
    const res = normalizeCandidate('http://daftar.situsjudol.co.id/amp', blacklist);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.normalized_domain).toBe('situsjudol.co.id');
    }
  });

  it('preserves unique subdomains on Private PSL free hosting/AMP platforms', () => {
    const pages = normalizeCandidate('https://gacor88.pages.dev/amp/', blacklist);
    const blog = normalizeCandidate('https://slot99.blogspot.com/2026/01/rtp.html', blacklist);
    const netlify = normalizeCandidate('https://rtp-live.netlify.app/', blacklist);

    expect(pages.ok && pages.normalized_domain).toBe('gacor88.pages.dev');
    expect(blog.ok && blog.normalized_domain).toBe('slot99.blogspot.com');
    expect(netlify.ok && netlify.normalized_domain).toBe('rtp-live.netlify.app');
  });

  it('strips CRT.sh wildcard prefix', () => {
    const res = normalizeCandidate('*.maxwin777.com', blacklist);
    expect(res.ok && res.normalized_domain).toBe('maxwin777.com');
  });

  it('rejects blacklisted CDN, social, and standard domains including subdomains', () => {
    expect(normalizeCandidate('https://fonts.googleapis.com/css2', blacklist)).toEqual({
      ok: false,
      reason: 'blacklisted',
    });
    expect(normalizeCandidate('https://www.w3.org/2000/svg', blacklist)).toEqual({
      ok: false,
      reason: 'blacklisted',
    });
    expect(normalizeCandidate('https://m.facebook.com/slot', blacklist)).toEqual({
      ok: false,
      reason: 'blacklisted',
    });
  });

  it('rejects static asset URLs', () => {
    expect(normalizeCandidate('https://zeus88.com/assets/app.js?v=1', blacklist)).toEqual({
      ok: false,
      reason: 'asset',
    });
    expect(normalizeCandidate('https://zeus88.com/logo.png', blacklist)).toEqual({
      ok: false,
      reason: 'asset',
    });
    expect(normalizeCandidate('font.woff2', blacklist)).toEqual({
      ok: false,
      reason: 'asset',
    });
  });

  it('rejects localhost and private/public IP literals', () => {
    expect(normalizeCandidate('http://localhost:3000/test', blacklist)).toEqual({
      ok: false,
      reason: 'private_ip',
    });
    expect(normalizeCandidate('http://127.0.0.1/admin', blacklist)).toEqual({
      ok: false,
      reason: 'private_ip',
    });
    expect(normalizeCandidate('http://192.168.1.10', blacklist)).toEqual({
      ok: false,
      reason: 'private_ip',
    });
  });

  it('extracts URLs and bare hostnames from messy text', () => {
    const messy = `
      Daftar slot gacor di https://www.gacor88.com/daftar?ref=1
      Link alternatif: m.togel777.net atau cek gacor99.pages.dev/amp
      Hubungi admin@gacor88.com atau lihat style.css
    `;
    const extracted = extractUrlsFromText(messy);
    expect(extracted).toContain('https://www.gacor88.com/daftar?ref=1');
    expect(extracted).toContain('m.togel777.net');
    expect(extracted).toContain('gacor99.pages.dev/amp');
    expect(extracted).not.toContain('admin@gacor88.com');
  });

  it('formats copy URL according to settings', () => {
    expect(formatCopyUrl('zeus88.com', 'https')).toBe('https://zeus88.com');
    expect(formatCopyUrl('zeus88.com', 'bare')).toBe('zeus88.com');
  });
});
