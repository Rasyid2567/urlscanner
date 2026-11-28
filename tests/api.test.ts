import { describe, expect, it } from 'vitest';
import { AppDatabase } from '../src/db.js';
import { createApp, createContext } from '../src/server.js';

describe('Hono API integration', () => {
  it('handles bulk import deduplication, claim, triage updates, archive views, export, and settings CRUD', async () => {
    const db = new AppDatabase(':memory:');
    const ctx = await createContext(db);
    const app = createApp(ctx, null);

    // Health check
    const healthResp = await app.request('/api/health');
    expect(healthResp.status).toBe(200);
    const healthJson = (await healthResp.json()) as { status: string; db_provider: string };
    expect(healthJson.status).toBe('ok');
    expect(healthJson.db_provider).toBe('sqlite');

    // Bulk import without auto_validate so test stays offline & deterministic
    const bulkResp = await app.request('/api/ingest/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        auto_validate: false,
        raw_text: `
          https://www.zeus88.com/login
          https://m.zeus88.com/daftar
          https://gacor.pages.dev/amp
          https://facebook.com/page
          https://zeus88.com/static/logo.png
        `,
      }),
    });
    expect(bulkResp.status).toBe(200);
    const bulkData = (await bulkResp.json()) as {
      inserted: number;
      duplicates: number;
      blacklisted: number;
      invalid: number;
      inserted_ids: number[];
    };
    expect(bulkData.inserted).toBe(2);
    expect(bulkData.duplicates).toBe(1);
    expect(bulkData.blacklisted).toBe(1);
    expect(bulkData.invalid).toBe(1);

    const [id1, id2] = bulkData.inserted_ids;
    await db.updateDomainValidation(id1!, {
      health_status: 'alive',
      final_url: 'https://zeus88.com/',
      redirect_chain: [{ url: 'https://zeus88.com/', status_code: 200 }],
      outbound_links: [],
      http_status: 200,
      ip_address: '103.10.10.10',
      page_title: 'ZEUS88 Slot Gacor',
      meta_description: null,
      confidence_score: 88,
      matched_keywords: [{ keyword: 'slot gacor', weight: 48, location: 'title' }],
      detection_notes: 'Sinyal: domain-pattern',
      trustpositif_blocked: false,
    });
    await db.updateDomainValidation(id2!, {
      health_status: 'cf_challenge',
      final_url: 'https://gacor.pages.dev/',
      redirect_chain: [],
      outbound_links: [],
      http_status: 403,
      ip_address: '104.21.1.1',
      page_title: 'Just a moment...',
      meta_description: null,
      confidence_score: 0,
      matched_keywords: [],
      detection_notes: 'Cloudflare challenge',
      trustpositif_blocked: false,
    });

    // Queue view only returns alive
    const qResp = await app.request('/api/domains?view=queue');
    const qJson = (await qResp.json()) as { items: Array<{ normalized_domain: string }> };
    expect(qJson.items).toHaveLength(1);
    expect(qJson.items[0]!.normalized_domain).toBe('zeus88.com');

    // Manual view returns cf_challenge
    const mResp = await app.request('/api/domains?view=manual');
    const mJson = (await mResp.json()) as { items: Array<{ normalized_domain: string }> };
    expect(mJson.items).toHaveLength(1);
    expect(mJson.items[0]!.normalized_domain).toBe('gacor.pages.dev');

    // 1-Click Copy & Claim
    const claimResp = await app.request(`/api/domains/${id1}/claim`, { method: 'POST' });
    expect(claimResp.status).toBe(200);
    const claimJson = (await claimResp.json()) as {
      copy_text: string;
      domain: { triage_status: string };
    };
    expect(claimJson.copy_text).toBe('https://zeus88.com');
    expect(claimJson.domain.triage_status).toBe('claimed');

    // Export TXT & CSV
    const txtResp = await app.request('/api/domains/export?format=txt&view=queue');
    expect(await txtResp.text()).toBe('https://zeus88.com\n');

    const csvResp = await app.request('/api/domains/export?format=csv&view=queue');
    const csvText = await csvResp.text();
    expect(csvText).toContain('url,normalized_domain,health_status');
    expect(csvText).toContain('zeus88.com,alive,claimed,88');

    // Update settings copy_format -> bare & test claim copy_text
    await app.request('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ copy_format: 'bare' }),
    });
    const claimBare = (await (
      await app.request(`/api/domains/${id1}/claim`, { method: 'POST' })
    ).json()) as { copy_text: string };
    expect(claimBare.copy_text).toBe('zeus88.com');

    // Keywords & Blacklist CRUD
    const kwCreate = await app.request('/api/settings/keywords', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ term: 'slot mania test', category: 'slot', weight: 40 }),
    });
    expect(kwCreate.status).toBe(201);
    const kwJson = (await kwCreate.json()) as { keyword: { id: number } };
    expect(
      (await app.request(`/api/settings/keywords/${kwJson.keyword.id}`, { method: 'DELETE' })).status
    ).toBe(200);

    const blCreate = await app.request('/api/settings/blacklist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ domain: 'noise-example.com', reason: 'test' }),
    });
    expect(blCreate.status).toBe(201);

    await ctx.db.close();
  });

  it('exports more than 1000 alive domains without truncation in TXT and CSV formats', async () => {
    const db = new AppDatabase(':memory:');
    const ctx = await createContext(db);
    const app = createApp(ctx, null);

    for (let i = 0; i < 1050; i++) {
      const domain = `export-test-${i}.com`;
      const ins = await db.insertDomainIgnore({
        normalized_domain: domain,
        original_url: `https://${domain}/`,
        source_type: 'bulk_import',
        source_seed: 'test',
        health_status: 'alive',
      });
      expect(ins.inserted).toBe(true);
    }

    const txtResp = await app.request('/api/domains/export?format=txt&view=queue');
    expect(txtResp.status).toBe(200);
    const txtLines = (await txtResp.text()).trim().split('\n');
    expect(txtLines).toHaveLength(1050);

    const csvResp = await app.request('/api/domains/export?format=csv&view=queue');
    expect(csvResp.status).toBe(200);
    const csvLines = (await csvResp.text()).trim().split('\n');
    expect(csvLines).toHaveLength(1051); // header + 1050 rows

    await ctx.db.close();
  });

  it('exposes database settings endpoints and validates Supabase URI and active job locks', async () => {
    const db = new AppDatabase(':memory:');
    const ctx = await createContext(db);
    const app = createApp(ctx, null);

    const getRes = await app.request('/api/settings/database');
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      database: { provider: string; has_supabase_url: boolean };
      active_jobs: boolean;
    };
    expect(getJson.database.provider).toBe('sqlite');
    expect(getJson.database.has_supabase_url).toBe(false);
    expect(getJson.active_jobs).toBe(false);

    const badTest = await app.request('/api/settings/database/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'supabase', supabase_url: 'http://not-postgres' }),
    });
    expect(badTest.status).toBe(400);
    const badTestJson = (await badTest.json()) as { ok: boolean; error?: string };
    expect(badTestJson.ok).toBe(false);

    const badPut = await app.request('/api/settings/database', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'supabase', supabase_url: 'invalid' }),
    });
    expect(badPut.status).toBe(400);

    // Simulate active job lock -> 409 Conflict
    const activeJob = await ctx.jobs.startPivotJob({
      seed: 'lock-test.com',
      sources: ['html'],
      deep: { enabled: false },
    });
    // Even if it finishes fast or is active, test deterministic hasActiveJobs check
    const origHasActive = ctx.jobs.hasActiveJobs.bind(ctx.jobs);
    ctx.jobs.hasActiveJobs = () => true;
    const conflictPut = await app.request('/api/settings/database', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'sqlite' }),
    });
    expect(conflictPut.status).toBe(409);
    ctx.jobs.hasActiveJobs = origHasActive;

    await ctx.jobs.cancelJob(activeJob.id);
    await ctx.jobs.waitForIdle();
    await ctx.db.close();
  });
});
