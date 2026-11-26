import crypto from 'node:crypto';
import type { AppDatabase } from '../db.js';
import type { DomainItem, JobItem, PivotSource, QueueCounts } from '../types.js';
import { runSeedPivotSources } from './pivoter.js';
import type { TrustPositifService } from './trustpositif.js';
import { validateDomain } from './validator.js';

export type JobEvent =
  | { type: 'job_update'; job: JobItem }
  | { type: 'domain_update'; domain: DomainItem }
  | { type: 'stats_update'; counts: QueueCounts };

type Subscriber = (event: JobEvent) => void;

export class JobManager {
  private readonly db: AppDatabase;
  private readonly trustPositif: TrustPositifService;
  private readonly subscribers = new Set<Subscriber>();
  private readonly activeTasks = new Set<Promise<void>>();

  constructor(db: AppDatabase, trustPositif: TrustPositifService) {
    this.db = db;
    this.trustPositif = trustPositif;
  }

  subscribe(fn: Subscriber): () => void {
    this.subscribers.add(fn);
    return () => {
      this.subscribers.delete(fn);
    };
  }

  private emit(event: JobEvent): void {
    for (const sub of this.subscribers) {
      try {
        sub(event);
      } catch {
        // Ignore dead listener
      }
    }
  }

  private emitJob(jobId: string): void {
    const job = this.db.getJob(jobId);
    if (job) {
      this.emit({ type: 'job_update', job });
    }
  }

  private emitCounts(): void {
    this.emit({ type: 'stats_update', counts: this.db.getQueueCounts() });
  }

  private track(promise: Promise<void>): void {
    this.activeTasks.add(promise);
    promise.finally(() => {
      this.activeTasks.delete(promise);
    });
  }

  async waitForIdle(): Promise<void> {
    await Promise.allSettled(Array.from(this.activeTasks));
  }

  startValidationJob(domainIds: number[], targetLabel = 'Bulk Validation'): JobItem {
    const id = crypto.randomUUID().slice(0, 8);
    const job = this.db.createJob(id, 'validate', targetLabel, domainIds.length);
    this.emitJob(id);

    this.track(this.runValidationPool(id, domainIds));
    return job;
  }

  startPivotJob(input: {
    seed: string;
    sources: PivotSource[];
    knownIp?: string | null;
    knownTitle?: string | null;
  }): JobItem {
    const id = crypto.randomUUID().slice(0, 8);
    const job = this.db.createJob(id, 'pivot', input.seed, 0);
    this.emitJob(id);

    this.track(this.runPivotPipeline(id, input));
    return job;
  }

  startTrustPositifSyncJob(sourceUrl: string): JobItem {
    const id = crypto.randomUUID().slice(0, 8);
    const job = this.db.createJob(id, 'trustpositif_sync', sourceUrl, 1);
    this.emitJob(id);

    this.track(
      (async () => {
        try {
          this.db.appendJobLog(id, `Downloading blocklist from ${sourceUrl}...`);
          this.emitJob(id);
          const result = await this.trustPositif.syncBlocklist(sourceUrl);
          this.db.appendJobLog(id, `Synced ${result.count} TrustPositif domains.`);
          this.db.updateJob(id, {
            status: 'completed',
            processed_items: 1,
            found_new: result.count,
            finished: true,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.db.appendJobLog(id, `Sync failed: ${msg}`);
          this.db.updateJob(id, {
            status: 'failed',
            error_message: msg,
            finished: true,
          });
        }
        this.emitJob(id);
      })()
    );
    return job;
  }

  private async runPivotPipeline(
    jobId: string,
    input: {
      seed: string;
      sources: PivotSource[];
      knownIp?: string | null;
      knownTitle?: string | null;
    }
  ): Promise<void> {
    try {
      const settings = this.db.getSettings();
      const blacklistSet = this.db.getBlacklistSet();

      this.db.appendJobLog(
        jobId,
        `Starting Seed Pivot "${input.seed}" [${input.sources.join(', ')}]`
      );
      this.emitJob(jobId);

      const pivotRes = await runSeedPivotSources(
        input.seed,
        input.sources,
        {
          apiKey: settings.urlscan_api_key,
          knownIp: input.knownIp,
          knownTitle: input.knownTitle,
        },
        blacklistSet
      );

      for (const line of pivotRes.logs) {
        this.db.appendJobLog(jobId, line);
      }

      const newIds: number[] = [];
      let duplicates = 0;
      for (const c of pivotRes.candidates) {
        const res = this.db.insertDomainIgnore({
          normalized_domain: c.normalized_domain,
          original_url: c.original_url,
          source_type: c.source_type,
          source_seed: input.seed,
        });
        if (res.inserted && res.id !== null) {
          newIds.push(res.id);
        } else {
          duplicates++;
        }
      }

      this.db.updateJob(jobId, {
        total_items: newIds.length,
        found_new: newIds.length,
        skipped_duplicate: duplicates,
      });
      this.db.appendJobLog(
        jobId,
        `Pivot result: ${newIds.length} new domain(s) queued, ${duplicates} duplicate(s) skipped.`
      );
      this.emitJob(jobId);
      this.emitCounts();

      await this.runValidationPool(jobId, newIds);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.db.appendJobLog(jobId, `Pivot error: ${msg}`);
      this.db.updateJob(jobId, {
        status: 'failed',
        error_message: msg,
        finished: true,
      });
      this.emitJob(jobId);
    }
  }

  private async runValidationPool(jobId: string, domainIds: number[]): Promise<void> {
    if (domainIds.length === 0) {
      this.db.updateJob(jobId, { status: 'completed', finished: true });
      this.emitJob(jobId);
      this.emitCounts();
      return;
    }

    const settings = this.db.getSettings();
    const keywords = this.db.listKeywords(true);
    const blacklistSet = this.db.getBlacklistSet();
    const concurrency = Math.max(1, settings.concurrency);

    let index = 0;
    let processed = 0;

    const worker = async () => {
      while (index < domainIds.length) {
        const currentIdx = index++;
        const domainId = domainIds[currentIdx];
        if (domainId === undefined) break;

        const row = this.db.getDomainById(domainId);
        if (!row) {
          processed++;
          continue;
        }

        this.db.markDomainChecking(domainId);
        try {
          const result = await validateDomain(row, {
            settings,
            keywords,
            blacklistSet,
            trustPositif: this.trustPositif,
          });
          const updated = this.db.updateDomainValidation(domainId, result);
          if (updated) {
            this.emit({ type: 'domain_update', domain: updated });
          }
        } catch (err) {
          const updated = this.db.updateDomainValidation(domainId, {
            health_status: 'dead',
            final_url: null,
            redirect_chain: [],
            outbound_links: [],
            http_status: null,
            ip_address: null,
            page_title: null,
            meta_description: null,
            confidence_score: 0,
            matched_keywords: [],
            detection_notes: err instanceof Error ? err.message : 'Validation failed',
            trustpositif_blocked: false,
          });
          if (updated) {
            this.emit({ type: 'domain_update', domain: updated });
          }
        }

        processed++;
        if (processed % 3 === 0 || processed === domainIds.length) {
          this.db.updateJob(jobId, { processed_items: processed });
          this.emitJob(jobId);
          this.emitCounts();
        }
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, domainIds.length) }, () => worker());
    await Promise.all(workers);

    this.db.appendJobLog(jobId, `Validation finished (${processed}/${domainIds.length} domains).`);
    this.db.updateJob(jobId, {
      status: 'completed',
      processed_items: processed,
      finished: true,
    });
    this.emitJob(jobId);
    this.emitCounts();
  }
}
