import { Hono } from 'hono';
import type { AppContext } from '../server.js';
import { formatCopyUrl } from '../services/normalizer.js';
import type { DomainView, HealthStatus, TriageStatus } from '../types.js';

const VALID_TRIAGE: Set<string> = new Set([
  'new',
  'claimed',
  'submitted',
  'valid',
  'duplicate',
  'rejected',
]);

const VALID_HEALTH: Set<string> = new Set([
  'pending',
  'checking',
  'alive',
  'cf_challenge',
  'dead',
  'parked',
  'blocked_isp',
  'blocked_trustpositif',
  'blocked_any',
]);

function csvEscape(val: string | number | null | undefined): string {
  const s = val === null || val === undefined ? '' : String(val);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function createDomainsRouter(ctx: AppContext): Hono {
  const app = new Hono();

  app.get('/', async (c) => {
    const view = (c.req.query('view') || 'queue') as DomainView;
    const healthRaw = c.req.query('health_status') || '';
    const triageRaw = c.req.query('triage_status') || '';
    const minScore = Number.parseInt(c.req.query('min_score') || '0', 10) || 0;
    const search = c.req.query('search') || '';
    const sort = (c.req.query('sort') || 'confidence_desc') as
      | 'confidence_desc'
      | 'newest'
      | 'domain_asc';
    const limit = Number.parseInt(c.req.query('limit') || '150', 10) || 150;
    const offset = Number.parseInt(c.req.query('offset') || '0', 10) || 0;

    const result = await ctx.db.listDomains({
      view,
      health_status: VALID_HEALTH.has(healthRaw)
        ? (healthRaw as HealthStatus | 'blocked_any')
        : '',
      triage_status: VALID_TRIAGE.has(triageRaw) ? (triageRaw as TriageStatus) : '',
      min_score: minScore,
      search,
      sort,
      limit,
      offset,
    });

    return c.json(result);
  });

  app.get('/export', async (c) => {
    const format = c.req.query('format') === 'csv' ? 'csv' : 'txt';
    const view = (c.req.query('view') || 'queue') as DomainView;
    const healthRaw = c.req.query('health_status') || '';
    const triageRaw = c.req.query('triage_status') || '';
    const minScore = Number.parseInt(c.req.query('min_score') || '0', 10) || 0;
    const search = c.req.query('search') || '';

    const settings = await ctx.db.getSettings();
    const res = await ctx.db.listDomains({
      view,
      health_status: VALID_HEALTH.has(healthRaw)
        ? (healthRaw as HealthStatus | 'blocked_any')
        : '',
      triage_status: VALID_TRIAGE.has(triageRaw) ? (triageRaw as TriageStatus) : '',
      min_score: minScore,
      search,
      sort: 'confidence_desc',
      all: true,
    });

    const dateTag = new Date().toISOString().slice(0, 10);
    if (format === 'txt') {
      const lines = res.items.map((d) =>
        formatCopyUrl(d.normalized_domain, settings.copy_format)
      );
      return c.text(lines.join('\n') + (lines.length ? '\n' : ''), 200, {
        'Content-Disposition': `attachment; filename="urlscanner-${view}-${dateTag}.txt"`,
        'Content-Type': 'text/plain; charset=utf-8',
      });
    }

    const header = [
      'url',
      'normalized_domain',
      'health_status',
      'triage_status',
      'confidence_score',
      'http_status',
      'ip_address',
      'page_title',
      'source_type',
      'source_seed',
      'claimed_by',
    ].join(',');
    const rows = res.items.map((d) =>
      [
        formatCopyUrl(d.normalized_domain, settings.copy_format),
        d.normalized_domain,
        d.health_status,
        d.triage_status,
        d.confidence_score,
        d.http_status,
        d.ip_address,
        d.page_title,
        d.source_type,
        d.source_seed,
        d.claimed_by,
      ]
        .map(csvEscape)
        .join(',')
    );
    const csv = [header, ...rows].join('\n') + '\n';
    return c.text(csv, 200, {
      'Content-Disposition': `attachment; filename="urlscanner-${view}-${dateTag}.csv"`,
      'Content-Type': 'text/csv; charset=utf-8',
    });
  });

  app.post('/bulk-status', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      ids?: number[];
      triage_status?: string;
    };
    if (!Array.isArray(body.ids) || !body.triage_status || !VALID_TRIAGE.has(body.triage_status)) {
      return c.json({ error: 'ids dan triage_status valid diperlukan' }, 400);
    }
    const updated = await ctx.db.bulkUpdateTriage(body.ids, body.triage_status as TriageStatus);
    return c.json({ updated, counts: await ctx.db.getQueueCounts() });
  });

  app.get('/:id', async (c) => {
    const id = Number.parseInt(c.req.param('id'), 10);
    if (Number.isNaN(id)) return c.json({ error: 'ID tidak valid' }, 400);
    const domain = await ctx.db.getDomainById(id);
    if (!domain) return c.json({ error: 'Domain tidak ditemukan' }, 404);
    return c.json({ domain });
  });

  app.post('/:id/claim', async (c) => {
    const id = Number.parseInt(c.req.param('id'), 10);
    if (Number.isNaN(id)) return c.json({ error: 'ID tidak valid' }, 400);
    const settings = await ctx.db.getSettings();
    const updated = await ctx.db.claimDomain(id, settings.claimer_name);
    if (!updated) return c.json({ error: 'Domain tidak ditemukan' }, 404);

    return c.json({
      domain: updated,
      copy_text: formatCopyUrl(updated.normalized_domain, settings.copy_format),
      counts: await ctx.db.getQueueCounts(),
    });
  });

  app.patch('/:id', async (c) => {
    const id = Number.parseInt(c.req.param('id'), 10);
    if (Number.isNaN(id)) return c.json({ error: 'ID tidak valid' }, 400);

    const body = (await c.req.json().catch(() => ({}))) as {
      triage_status?: string;
      health_status?: string;
      detection_notes?: string | null;
    };

    if (body.triage_status && !VALID_TRIAGE.has(body.triage_status)) {
      return c.json({ error: 'triage_status tidak valid' }, 400);
    }
    if (
      body.health_status &&
      (!VALID_HEALTH.has(body.health_status) || body.health_status === 'blocked_any')
    ) {
      return c.json({ error: 'health_status tidak valid' }, 400);
    }

    const updated = await ctx.db.updateDomainTriage(id, {
      triage_status: body.triage_status as TriageStatus | undefined,
      health_status: body.health_status as HealthStatus | undefined,
      detection_notes: body.detection_notes,
    });
    if (!updated) return c.json({ error: 'Domain tidak ditemukan' }, 404);

    return c.json({ domain: updated, counts: await ctx.db.getQueueCounts() });
  });

  app.post('/:id/recheck', async (c) => {
    const id = Number.parseInt(c.req.param('id'), 10);
    if (Number.isNaN(id)) return c.json({ error: 'ID tidak valid' }, 400);
    const domain = await ctx.db.getDomainById(id);
    if (!domain) return c.json({ error: 'Domain tidak ditemukan' }, 404);

    const job = await ctx.jobs.startValidationJob([id], `Re-check ${domain.normalized_domain}`);
    return c.json({ job });
  });

  app.delete('/:id', async (c) => {
    const id = Number.parseInt(c.req.param('id'), 10);
    if (Number.isNaN(id)) return c.json({ error: 'ID tidak valid' }, 400);
    const deleted = await ctx.db.deleteDomain(id);
    if (!deleted) return c.json({ error: 'Domain tidak ditemukan' }, 404);
    return c.json({ deleted: true, counts: await ctx.db.getQueueCounts() });
  });

  return app;
}
