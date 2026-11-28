import { Hono } from 'hono';
import type { AppContext } from '../server.js';
import { extractUrlsFromText, normalizeCandidate } from '../services/normalizer.js';
import type { DeepPivotConfig, IngestBulkResult, PivotSource } from '../types.js';

const ALL_SOURCES: PivotSource[] = ['crtsh', 'urlscan', 'html'];

function sanitizeSources(raw: unknown): PivotSource[] {
  if (!Array.isArray(raw)) return ALL_SOURCES;
  const valid = raw.filter((s): s is PivotSource => ALL_SOURCES.includes(s as PivotSource));
  return valid.length > 0 ? valid : ALL_SOURCES;
}

function sanitizeDeepConfig(raw: unknown): Partial<DeepPivotConfig> | undefined {
  if (typeof raw === 'boolean') {
    return { enabled: raw };
  }
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const out: Partial<DeepPivotConfig> = {};
  if (typeof obj.enabled === 'boolean') out.enabled = obj.enabled;
  if (typeof obj.max_depth === 'number' && !Number.isNaN(obj.max_depth)) {
    out.max_depth = obj.max_depth;
  }
  if (typeof obj.max_domains === 'number' && !Number.isNaN(obj.max_domains)) {
    out.max_domains = obj.max_domains;
  }
  if (typeof obj.min_score_to_expand === 'number' && !Number.isNaN(obj.min_score_to_expand)) {
    out.min_score_to_expand = obj.min_score_to_expand;
  }
  if (typeof obj.expand_priority_links === 'boolean') {
    out.expand_priority_links = obj.expand_priority_links;
  }
  if (typeof obj.expand_redirects === 'boolean') {
    out.expand_redirects = obj.expand_redirects;
  }
  if (typeof obj.osint_delay_ms === 'number' && !Number.isNaN(obj.osint_delay_ms)) {
    out.osint_delay_ms = obj.osint_delay_ms;
  }
  return out;
}

export function createIngestRouter(ctx: AppContext): Hono {
  const app = new Hono();

  app.post('/bulk', async (c) => {
    let rawText = '';
    let sourceSeed: string | null = 'bulk_import';
    let autoValidate = true;
    let autoPivot = false;
    let sources: PivotSource[] = ALL_SOURCES;
    let deepOverride: Partial<DeepPivotConfig> | undefined;

    const contentType = c.req.header('content-type') || '';
    if (contentType.includes('multipart/form-data')) {
      const form = await c.req.parseBody();
      const textField = form.raw_text;
      if (typeof textField === 'string') rawText += `${textField}\n`;
      const seedField = form.source_seed;
      if (typeof seedField === 'string' && seedField.trim()) sourceSeed = seedField.trim();
      const fileField = form.file;
      if (fileField && typeof fileField === 'object' && 'text' in fileField) {
        rawText += await fileField.text();
      }
      if (form.auto_validate === 'false') autoValidate = false;
      if (form.auto_pivot === 'true') autoPivot = true;
    } else {
      const body = (await c.req.json().catch(() => ({}))) as {
        raw_text?: string;
        source_seed?: string;
        auto_validate?: boolean;
        auto_pivot?: boolean;
        sources?: string[];
        deep?: boolean | Partial<DeepPivotConfig>;
      };
      rawText = body.raw_text ?? '';
      if (body.source_seed) sourceSeed = body.source_seed;
      if (body.auto_validate === false) autoValidate = false;
      if (body.auto_pivot === true) autoPivot = true;
      sources = sanitizeSources(body.sources);
      deepOverride = sanitizeDeepConfig(body.deep);
    }

    if (!rawText.trim()) {
      return c.json({ error: 'Teks URL atau file tidak boleh kosong' }, 400);
    }

    const blacklistSet = await ctx.db.getBlacklistSet();
    const extracted = extractUrlsFromText(rawText);

    let inserted = 0;
    let duplicates = 0;
    let blacklisted = 0;
    let invalid = 0;
    const insertedIds: number[] = [];
    const seenInBatch = new Set<string>();

    for (const candidate of extracted) {
      const norm = normalizeCandidate(candidate, blacklistSet);
      if (!norm.ok) {
        if (norm.reason === 'blacklisted') blacklisted++;
        else invalid++;
        continue;
      }

      if (seenInBatch.has(norm.normalized_domain)) {
        duplicates++;
        continue;
      }
      seenInBatch.add(norm.normalized_domain);

      const res = await ctx.db.insertDomainIgnore({
        normalized_domain: norm.normalized_domain,
        original_url: norm.original_url,
        source_type: 'bulk_import',
        source_seed: sourceSeed,
      });

      if (res.inserted && res.id !== null) {
        inserted++;
        insertedIds.push(res.id);
      } else {
        duplicates++;
      }
    }

    let jobId: string | null = null;
    if (autoPivot && insertedIds.length > 0) {
      const job = await ctx.jobs.startPivotJob({
        seed: sourceSeed || 'bulk_import',
        initialDomainIds: insertedIds,
        sources,
        deep: { ...deepOverride, enabled: true },
      });
      jobId = job.id;
    } else if (autoValidate && insertedIds.length > 0) {
      const job = await ctx.jobs.startValidationJob(
        insertedIds,
        `Bulk Import (${insertedIds.length} domain)`
      );
      jobId = job.id;
    }

    const result: IngestBulkResult = {
      total_extracted: extracted.length,
      inserted,
      duplicates,
      blacklisted,
      invalid,
      inserted_ids: insertedIds,
      job_id: jobId,
    };

    return c.json(result);
  });

  app.post('/pivot', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      seed?: string;
      seeds?: string[];
      domain_id?: number;
      sources?: string[];
      deep?: boolean | Partial<DeepPivotConfig>;
    };

    let seed = (body.seed ?? '').trim();
    const seeds = Array.isArray(body.seeds)
      ? body.seeds.map((s) => (typeof s === 'string' ? s.trim() : '')).filter(Boolean)
      : undefined;
    let knownIp: string | null = null;
    let knownTitle: string | null = null;

    if (typeof body.domain_id === 'number') {
      const existing = await ctx.db.getDomainById(body.domain_id);
      if (!existing) {
        return c.json({ error: 'Domain tidak ditemukan' }, 404);
      }
      seed = existing.normalized_domain;
      knownIp = existing.ip_address;
      knownTitle = existing.page_title;
    }

    if (!seed && seeds && seeds.length > 0) {
      seed = seeds.length === 1 ? seeds[0]! : `${seeds[0]} (+${seeds.length - 1})`;
    }

    if (!seed) {
      return c.json({ error: 'Seed URL/brand atau domain_id wajib diisi' }, 400);
    }

    const sources = sanitizeSources(body.sources);
    const deep = sanitizeDeepConfig(body.deep);

    const job = await ctx.jobs.startPivotJob({
      seed,
      seeds,
      sources,
      knownIp,
      knownTitle,
      deep,
    });

    return c.json({ job });
  });

  return app;
}
