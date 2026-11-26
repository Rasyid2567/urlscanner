import * as cheerio from 'cheerio';
import type { KeywordRow, MatchedKeyword } from '../types.js';

export interface ScoreHtmlResult {
  title: string | null;
  meta_description: string | null;
  confidence_score: number;
  matched_keywords: MatchedKeyword[];
  signals: string[];
  has_amp: boolean;
  amp_url: string | null;
}

const DOMAIN_JUDOL_REGEX =
  /(slot|gacor|maxwin|togel|toto|rtp|casino|sbobet|poker|jackpot|scatter|jp\d*|bet\d*|88|777|138|303)/i;

export function scoreHtml(
  html: string,
  normalizedDomain: string,
  _finalUrl: string | null,
  enabledKeywords: KeywordRow[]
): ScoreHtmlResult {
  const $ = cheerio.load(html);

  const rawTitle =
    $('title').first().text().trim() ||
    $('meta[property="og:title"]').attr('content')?.trim() ||
    '';
  const title = rawTitle ? rawTitle.slice(0, 300) : null;

  const rawMeta =
    $('meta[name="description"]').attr('content')?.trim() ||
    $('meta[property="og:description"]').attr('content')?.trim() ||
    '';
  const metaDescription = rawMeta ? rawMeta.slice(0, 500) : null;

  const headingsText = $('h1, h2')
    .map((_, el) => $(el).text().trim())
    .get()
    .join(' ');

  const ampHref = $('link[rel="amphtml"]').attr('href')?.trim() || null;
  const isAmpPage =
    Boolean(ampHref) ||
    $('html').attr('amp') !== undefined ||
    $('html').attr('⚡') !== undefined;

  // Strip noisy tags before reading body text
  $('script, style, noscript, svg').remove();
  const bodyText = $('body').text().replace(/\s+/g, ' ').trim().slice(0, 30000);

  const titleLower = (rawTitle || '').toLowerCase();
  const metaAndHeadingsLower = `${rawMeta} ${headingsText}`.toLowerCase();
  const bodyLower = bodyText.toLowerCase();

  let score = 0;
  const matched: MatchedKeyword[] = [];
  const signals: string[] = [];

  for (const kw of enabledKeywords) {
    if (!kw.enabled) continue;
    const term = kw.term.toLowerCase().trim();
    if (!term) continue;

    if (titleLower.includes(term)) {
      const pts = Math.round(kw.weight * 1.5);
      score += pts;
      matched.push({ keyword: kw.term, weight: pts, location: 'title' });
    } else if (metaAndHeadingsLower.includes(term)) {
      const pts = Math.round(kw.weight * 1.2);
      score += pts;
      matched.push({ keyword: kw.term, weight: pts, location: 'meta' });
    } else if (bodyLower.includes(term)) {
      score += kw.weight;
      matched.push({ keyword: kw.term, weight: kw.weight, location: 'body' });
    }
  }

  // Domain name pattern signal
  if (DOMAIN_JUDOL_REGEX.test(normalizedDomain)) {
    score += 15;
    signals.push('domain-pattern');
    matched.push({ keyword: 'domain-pattern', weight: 15, location: 'domain' });
  }

  // AMP signal combined with at least 1 matched keyword
  if (isAmpPage && matched.some((m) => m.location !== 'domain')) {
    score += 10;
    signals.push('amp-judol');
    matched.push({ keyword: 'amphtml', weight: 10, location: 'signal' });
  } else if (isAmpPage) {
    signals.push('amp-present');
  }

  // CTA trio: Daftar + Login + Link Alternatif
  const fullLower = `${titleLower} ${metaAndHeadingsLower} ${bodyLower}`;
  const hasLogin = /\blogin\b|\bmasuk\b/.test(fullLower);
  const hasDaftar = /\bdaftar\b|\bregister\b/.test(fullLower);
  const hasAlt = /link alternatif|rtp live|deposit|withdraw/.test(fullLower);
  if (hasLogin && hasDaftar && hasAlt) {
    score += 10;
    signals.push('cta-login-daftar-alt');
    matched.push({ keyword: 'login+daftar+alt', weight: 10, location: 'signal' });
  }

  const clamped = Math.min(100, Math.max(0, score));
  matched.sort((a, b) => b.weight - a.weight);

  return {
    title,
    meta_description: metaDescription,
    confidence_score: clamped,
    matched_keywords: matched,
    signals,
    has_amp: isAmpPage,
    amp_url: ampHref,
  };
}
