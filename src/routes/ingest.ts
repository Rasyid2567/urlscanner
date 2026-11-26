import { Hono } from 'hono';
import type { AppContext } from '../server.js';
import { extractUrlsFromText, normalizeCandidate } from '../services/normalizer.js';
import type { IngestBulkResult, PivotSource } from '../types.js';

const ALL_SOURCES: PivotSource[] = ['crtsh', 'urlscan', 'html'];

export function createIngestRouter(ctx: AppContext): Hono {
  const app = new Hono();

  app.post('/bulk', async (c) => {
    let rawText = '';
    let sourceSeed: string | null = 'bulk_import';
    let autoValidate = true;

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
    } else {
      const body = (await c.req.json().catch(() => ({}))) as {
        raw_text?: string;
        source_seed?: string;
        auto_validate?: boolean;
      };
      rawText = body.raw_text ?? '';
      if (body.source_seed) sourceSeed = body.source_seed;
      if (body.auto_validate === false) autoValidate = false;
    }

    if (!rawText.trim()) {
      return c.json({ error: 'Teks URL atau file tidak boleh kosong' }, 400);
    }

    const blacklistSet = ctx.db.getBlacklistSet();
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

      const res = ctx.db.insertDomainIgnore({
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
    if (autoValidate && insertedIds.length > 0) {
      const job = ctx.jobs.startValidationJob(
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
      domain_id?: number;
      sources?: string[];
    };

    let seed = (body.seed ?? '').trim();
    let knownIp: string | null = null;
    let knownTitle: string | null = null;

    if (typeof body.domain_id === 'number') {
      const existing = ctx.db.getDomainById(body.domain_id);
      if (!existing) {
        return c.json({ error: 'Domain tidak ditemukan' }, 404);
      }
      seed = existing.normalized_domain;
      knownIp = existing.ip_address;
      knownTitle = existing.page_title;
    }

    if (!seed) {
      return c.json({ error: 'Seed URL/brand atau domain_id wajib diisi' }, 400);
    }

    const requestedSources = Array.isArray(body.sources)
      ? body.sources.filter((s): s is PivotSource =>
          ALL_SOURCES.includes(s as PivotSource)
        )
      : ALL_SOURCES;
    const sources: PivotSource[] =
      requestedSources.length > 0 ? requestedSources : ALL_SOURCES;

    const job = ctx.jobs.startPivotJob({
      seed,
      sources,
      knownIp,
      knownTitle,
    });

    return c.json({ job });
  });

  return app;
}
