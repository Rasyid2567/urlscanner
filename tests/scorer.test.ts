import { describe, expect, it } from 'vitest';
import { DEFAULT_KEYWORDS } from '../src/config.js';
import { scoreHtml } from '../src/services/scorer.js';
import type { KeywordRow } from '../src/types.js';

const keywords: KeywordRow[] = DEFAULT_KEYWORDS.map((k, idx) => ({
  id: idx + 1,
  term: k.term,
  category: k.category,
  weight: k.weight,
  enabled: 1,
}));

describe('scorer', () => {
  it('scores judol page high and weights title matches above body matches', () => {
    const html = `
      <html amp>
        <head>
          <title>ZEUS88: Situs Slot Gacor Maxwin & RTP Live Terpercaya</title>
          <meta name="description" content="Daftar dan login slot online deposit pulsa tanpa potongan serta bandar togel online.">
          <link rel="amphtml" href="https://amp.zeus88.pages.dev/">
        </head>
        <body>
          <h1>Link Alternatif Zeus88</h1>
          <a href="/login">Login</a>
          <a href="/daftar">Daftar</a>
          <p>Mainkan Gates of Olympus dan Mahjong Ways dengan deposit 10k.</p>
        </body>
      </html>
    `;
    const res = scoreHtml(html, 'zeus88.com', 'https://zeus88.com', keywords);
    expect(res.confidence_score).toBe(100);
    expect(res.has_amp).toBe(true);
    expect(res.title).toContain('ZEUS88');
    expect(res.matched_keywords.some((m) => m.location === 'title')).toBe(true);
    expect(res.signals).toContain('domain-pattern');
    expect(res.signals).toContain('amp-judol');
    expect(res.signals).toContain('cta-login-daftar-alt');
  });

  it('scores benign news/blog HTML as 0', () => {
    const html = `
      <html>
        <head>
          <title>Catatan Resep Kopi Tubruk Rumahan</title>
          <meta name="description" content="Cara menyeduh kopi hitam arabika dengan suhu air tepat.">
        </head>
        <body>
          <h1>Panduan Seduh Manual</h1>
          <p>Gunakan 15 gram biji kopi giling sedang untuk 225 ml air panas.</p>
        </body>
      </html>
    `;
    const res = scoreHtml(html, 'kopirumah.id', 'https://kopirumah.id', keywords);
    expect(res.confidence_score).toBe(0);
    expect(res.matched_keywords).toHaveLength(0);
  });
});
