import { describe, expect, it } from 'vitest';
import { DEFAULT_BLACKLIST_DOMAINS } from '../src/config.js';
import { AppDatabase, toDatabaseInfo } from '../src/db.js';
import { createApp } from '../src/server.js';
import { JobManager } from '../src/services/jobs.js';
import {
  createPivotSessionDedupe,
  pivotCrtSh,
  pivotUrlScan,
} from '../src/services/pivoter.js';
import { TrustPositifService } from '../src/services/trustpositif.js';
import type { FetchLike, ValidationResult } from '../src/services/validator.js';

const blacklist = new Set(DEFAULT_BLACKLIST_DOMAINS.map((b) => b.domain));

function headers(map: Record<string, string> = {}) {
  const lower = Object.fromEntries(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (n: string) => lower[n.toLowerCase()] ?? null };
}

function makeValidationResult(partial: Partial<ValidationResult>): ValidationResult {
  return {
    health_status: 'alive',
    final_url: null,
    redirect_chain: [],
    outbound_links: [],
    http_status: 200,
    ip_address: '103.55.10.10',
    page_title: null,
    meta_description: null,
    confidence_score: 0,
    matched_keywords: [],
    detection_notes: null,
    trustpositif_blocked: false,
    ...partial,
  };
}

describe('deep recursive auto-pivot', () => {
  it('follows multi-hop bridges, outbound links, and OSINT mirrors to root domains', async () => {
    const db = new AppDatabase(':memory:');
    const trustPositif = new TrustPositifService(db);
    await trustPositif.init();

    const osintCalls: Array<{ seed: string; knownIp?: string | null; knownTitle?: string | null }> = [];

    const jobs = new JobManager(db, trustPositif, {
      runPivotFn: async (seed, _sources, opts) => {
        osintCalls.push({ seed, knownIp: opts.knownIp, knownTitle: opts.knownTitle });
        if (seed === 'root.com') {
          return {
            candidates: [
              {
                normalized_domain: 'bridge.pages.dev',
                original_url: 'https://bridge.pages.dev/',
                source_type: 'seed_html',
              },
            ],
            logs: ['Hop 1 mock: found bridge.pages.dev'],
          };
        }
        if (seed === 'main88.com') {
          return {
            candidates: [
              {
                normalized_domain: 'main88vip.com',
                original_url: 'https://main88vip.com/',
                source_type: 'seed_crtsh',
              },
              {
                normalized_domain: 'ip-mirror.xyz',
                original_url: 'https://ip-mirror.xyz/',
                source_type: 'seed_urlscan',
              },
            ],
            logs: ['Hop 3 OSINT mock: found main88vip.com and ip-mirror.xyz'],
          };
        }
        return { candidates: [], logs: [] };
      },
      validateDomainFn: async (domain) => {
        if (domain.normalized_domain === 'bridge.pages.dev') {
          return makeValidationResult({
            final_url: 'https://bridge.pages.dev/',
            confidence_score: 10, // Low score, only qualifies via priority CTA bridge
            page_title: 'Portal Resmi',
            outbound_links: [
              {
                url: 'https://main88.com/register',
                normalized_domain: 'main88.com',
                label: 'Daftar Sekarang',
                priority: true,
              },
              {
                url: 'https://unrelated-blog.org/about',
                normalized_domain: 'unrelated-blog.org',
                label: 'About',
                priority: false,
              },
            ],
          });
        }
        if (domain.normalized_domain === 'main88.com') {
          return makeValidationResult({
            final_url: 'https://main88.com/',
            confidence_score: 90,
            ip_address: '103.55.10.10',
            page_title: 'MAIN88 Slot Gacor',
            outbound_links: [
              {
                url: 'https://alt88.net/login',
                normalized_domain: 'alt88.net',
                label: 'Login Alternatif',
                priority: true,
              },
            ],
          });
        }
        return makeValidationResult({
          final_url: `https://${domain.normalized_domain}/`,
          confidence_score: 15, // Leaf node without priority links -> stops naturally
          page_title: 'Leaf Mirror',
        });
      },
    });

    const job = await jobs.startPivotJob({
      seed: 'root.com',
      sources: ['crtsh', 'urlscan', 'html'],
      deep: {
        enabled: true,
        max_depth: 5,
        max_domains: 100,
        min_score_to_expand: 25,
        osint_delay_ms: 200,
      },
    });

    await jobs.waitForIdle();
    const done = (await db.getJob(job.id))!;
    expect(done.status).toBe('completed');
    expect(done.found_new).toBe(5);

    const bridge = (await db.getDomainByNormalized('bridge.pages.dev'))!;
    const main88 = (await db.getDomainByNormalized('main88.com'))!;
    const alt88 = (await db.getDomainByNormalized('alt88.net'))!;
    const vip = (await db.getDomainByNormalized('main88vip.com'))!;
    const ipMirror = (await db.getDomainByNormalized('ip-mirror.xyz'))!;

    expect(bridge.pivot_depth).toBe(1);
    expect(bridge.parent_domain).toBe('root.com');
    expect(main88.pivot_depth).toBe(2);
    expect(main88.parent_domain).toBe('bridge.pages.dev');
    expect(main88.source_type).toBe('pivot_outbound');

    expect(alt88.pivot_depth).toBe(3);
    expect(alt88.parent_domain).toBe('main88.com');
    expect(vip.pivot_depth).toBe(3);
    expect(vip.parent_domain).toBe('main88.com');
    expect(ipMirror.pivot_depth).toBe(3);
    expect(ipMirror.parent_domain).toBe('main88.com');

    // Low-score non-priority link must not be queued
    expect(await db.getDomainByNormalized('unrelated-blog.org')).toBeNull();

    // Bridge did NOT trigger OSINT (only root.com and main88.com did)
    expect(osintCalls.map((c) => c.seed)).toEqual(['root.com', 'main88.com']);
    expect(osintCalls[1]?.knownIp).toBe('103.55.10.10');
    expect(osintCalls[1]?.knownTitle).toBe('MAIN88 Slot Gacor');

    await db.close();
  });

  it('deduplicates repeated brand, IP, and title queries across a pivot session', async () => {
    const dedupe = createPivotSessionDedupe();
    let crtCalls = 0;
    const urlscanQueries: string[] = [];

    const fetchFn: FetchLike = async (url) => {
      if (url.startsWith('https://crt.sh')) {
        crtCalls++;
        return {
          status: 200,
          headers: headers(),
          text: async () =>
            JSON.stringify([{ common_name: 'zeus88vip.com', name_value: 'zeus88vip.com' }]),
        };
      }
      urlscanQueries.push(decodeURIComponent(url));
      return {
        status: 200,
        headers: headers(),
        text: async () => JSON.stringify({ results: [] }),
      };
    };

    await pivotCrtSh('zeus88.com', blacklist, fetchFn, { dedupe, osintDelayMs: 0, isRootSeed: true });
    await pivotCrtSh('zeus88.net', blacklist, fetchFn, { dedupe, osintDelayMs: 0 });
    expect(crtCalls).toBe(1);

    await pivotUrlScan(
      'zeus88.com',
      { knownIp: '103.55.10.10', knownTitle: 'ZEUS88 Slot Gacor', dedupe, osintDelayMs: 0 },
      blacklist,
      fetchFn
    );
    await pivotUrlScan(
      'zeus88.net',
      { knownIp: '103.55.10.10', knownTitle: 'ZEUS88 Slot Gacor', dedupe, osintDelayMs: 0 },
      blacklist,
      fetchFn
    );

    const ipQueries = urlscanQueries.filter((u) => u.includes('page.ip:103.55.10.10'));
    const titleQueries = urlscanQueries.filter((u) => u.includes('ZEUS88 Slot Gacor'));
    expect(ipQueries).toHaveLength(1);
    expect(titleQueries).toHaveLength(1);
  });

  it('terminates cleanly on cyclic links and respects max_depth and max_domains guardrails', async () => {
    const db = new AppDatabase(':memory:');
    const trustPositif = new TrustPositifService(db);
    await trustPositif.init();

    const manyLinks = Array.from({ length: 12 }, (_, i) => ({
      url: `https://mirror-${i + 1}88.com/`,
      normalized_domain: `mirror-${i + 1}88.com`,
      label: 'Daftar',
      priority: true,
    }));

    const jobs = new JobManager(db, trustPositif, {
      runPivotFn: async (seed) => {
        if (seed === 'alpha88.com') {
          return {
            candidates: [
              {
                normalized_domain: 'beta88.com',
                original_url: 'https://beta88.com/',
                source_type: 'seed_html',
              },
            ],
            logs: [],
          };
        }
        if (seed === 'zeta88.com') {
          return {
            candidates: [
              {
                normalized_domain: 'zeta1.com',
                original_url: 'https://zeta1.com/',
                source_type: 'seed_html',
              },
            ],
            logs: [],
          };
        }
        return { candidates: [], logs: [] };
      },
      validateDomainFn: async (domain) => {
        if (domain.normalized_domain === 'beta88.com') {
          return makeValidationResult({
            confidence_score: 85,
            outbound_links: [
              {
                url: 'https://alpha88.com/',
                normalized_domain: 'alpha88.com',
                label: 'Home',
                priority: true,
              },
              ...manyLinks,
            ],
          });
        }
        if (domain.normalized_domain === 'zeta1.com') {
          return makeValidationResult({
            confidence_score: 90,
            outbound_links: [
              {
                url: 'https://zeta2.com/',
                normalized_domain: 'zeta2.com',
                label: 'Login',
                priority: true,
              },
            ],
          });
        }
        return makeValidationResult({
          confidence_score: 85,
          outbound_links: [
            {
              url: 'https://tail-extra88.com/',
              normalized_domain: 'tail-extra88.com',
              label: 'Alt',
              priority: true,
            },
          ],
        });
      },
    });

    // Guardrail: max_domains = 10 stops cleanly at 10 even with 12+ outbound links & cycle back to alpha88.com
    const cappedJob = await jobs.startPivotJob({
      seed: 'alpha88.com',
      sources: ['html'],
      deep: { enabled: true, max_depth: 5, max_domains: 10, min_score_to_expand: 25 },
    });
    await jobs.waitForIdle();
    const cappedDone = (await db.getJob(cappedJob.id))!;
    expect(cappedDone.status).toBe('completed');
    expect(cappedDone.found_new).toBe(10);
    expect(await db.getDomainByNormalized('beta88.com')).not.toBeNull();
    expect(await db.getDomainByNormalized('mirror-1288.com')).toBeNull();

    // Guardrail: max_depth = 1 does not expand zeta1.com into zeta2.com
    const depthJob = await jobs.startPivotJob({
      seed: 'zeta88.com',
      sources: ['html'],
      deep: { enabled: true, max_depth: 1, max_domains: 100, min_score_to_expand: 25 },
    });
    await jobs.waitForIdle();
    expect((await db.getJob(depthJob.id))!.status).toBe('completed');
    expect(await db.getDomainByNormalized('zeta1.com')).not.toBeNull();
    expect(await db.getDomainByNormalized('zeta2.com')).toBeNull();

    await db.close();
  });

  it('supports cancelling an in-flight pivot job via JobManager and API and preserves zero settings', async () => {
    const db = new AppDatabase(':memory:');
    const trustPositif = new TrustPositifService(db);
    await trustPositif.init();

    let abortObserved = false;
    let markEntered!: () => void;
    const enteredRunPivot = new Promise<void>((resolve) => {
      markEntered = resolve;
    });

    const jobs = new JobManager(db, trustPositif, {
      runPivotFn: async (_seed, _sources, opts) => {
        markEntered();
        await new Promise<void>((resolve) => {
          if (opts.signal?.aborted) {
            abortObserved = true;
            resolve();
            return;
          }
          opts.signal?.addEventListener(
            'abort',
            () => {
              abortObserved = true;
              resolve();
            },
            { once: true }
          );
        });
        return { candidates: [], logs: [] };
      },
      validateDomainFn: async () => makeValidationResult({ confidence_score: 80 }),
    });

    const dbConfig = { provider: 'sqlite' as const, supabase_url: '' };
    const app = createApp(
      {
        db,
        dbConfig,
        dataDir: ':memory:',
        trustPositif,
        jobs,
        getDatabaseInfo: () => toDatabaseInfo(dbConfig, ':memory:'),
        switchDatabase: async () => toDatabaseInfo(dbConfig, ':memory:'),
      },
      null
    );

    // Zero settings must not fall back to defaults
    const putResp = await app.request('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        auto_pivot_default: false,
        auto_pivot_max_depth: 0,
        auto_pivot_min_score: 0,
      }),
    });
    expect(putResp.status).toBe(200);
    const putJson = (await putResp.json()) as {
      settings: {
        auto_pivot_default: boolean;
        auto_pivot_max_depth: number;
        auto_pivot_min_score: number;
      };
    };
    expect(putJson.settings.auto_pivot_default).toBe(false);
    expect(putJson.settings.auto_pivot_max_depth).toBe(0);
    expect(putJson.settings.auto_pivot_min_score).toBe(0);

    // Start & cancel job via API
    const startResp = await app.request('/api/ingest/pivot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ seed: 'slow88.com', deep: true }),
    });
    expect(startResp.status).toBe(200);
    const { job } = (await startResp.json()) as { job: { id: string } };
    await enteredRunPivot;

    const cancelResp = await app.request(`/api/jobs/${job.id}/cancel`, { method: 'POST' });
    expect(cancelResp.status).toBe(200);
    const cancelJson = (await cancelResp.json()) as { job: { status: string } };
    expect(cancelJson.job.status).toBe('cancelled');

    await jobs.waitForIdle();
    expect(abortObserved).toBe(true);
    expect((await db.getJob(job.id))?.status).toBe('cancelled');

    const missingCancel = await app.request('/api/jobs/nonexistent/cancel', { method: 'POST' });
    expect(missingCancel.status).toBe(404);

    // Bulk import with auto_pivot=true triggers a pivot job
    const bulkResp = await app.request('/api/ingest/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        raw_text: 'https://seedimport88.com/',
        auto_pivot: true,
        sources: ['html'],
      }),
    });
    expect(bulkResp.status).toBe(200);
    const bulkJson = (await bulkResp.json()) as { job_id: string | null };
    expect(bulkJson.job_id).toBeTruthy();
    const bulkJob = (await db.getJob(bulkJson.job_id!))!;
    expect(bulkJob.job_type).toBe('pivot');
    await app.request(`/api/jobs/${bulkJob.id}/cancel`, { method: 'POST' });
    await jobs.waitForIdle();

    await db.close();
  });
});
