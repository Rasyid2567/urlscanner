import crypto from 'node:crypto';
import type { DatabaseAdapter } from '../db.js';
import type {
  DeepPivotConfig,
  DomainItem,
  JobItem,
  PivotSource,
  QueueCounts,
  SettingsMap,
} from '../types.js';
import { normalizeCandidate } from './normalizer.js';
import {
  createPivotSessionDedupe,
  extractCandidatesFromValidatedDomain,
  runSeedPivotSources,
  type PivotCandidate,
} from './pivoter.js';
import type { TrustPositifService } from './trustpositif.js';
import { validateDomain } from './validator.js';

export type JobEvent =
  | { type: 'job_update'; job: JobItem }
  | { type: 'domain_update'; domain: DomainItem }
  | { type: 'stats_update'; counts: QueueCounts };

type Subscriber = (event: JobEvent) => void;

export interface JobManagerDeps {
  validateDomainFn?: typeof validateDomain;
  runPivotFn?: typeof runSeedPivotSources;
}

export interface StartPivotInput {
  seed: string;
  seeds?: string[];
  initialDomainIds?: number[];
  sources: PivotSource[];
  knownIp?: string | null;
  knownTitle?: string | null;
  deep?: Partial<DeepPivotConfig>;
}

interface PivotFrontierNode {
  seed: string;
  normalizedDomain: string;
  depth: number;
  isRootSeed: boolean;
  alreadyValidatedHtml: boolean;
  osintAllowed: boolean;
  existingDomain?: DomainItem;
  knownIp?: string | null;
  knownTitle?: string | null;
  parentDomain?: string | null;
}

export class JobManager {
  private db: DatabaseAdapter;
  private readonly trustPositif: TrustPositifService;
  private readonly validateDomainFn: typeof validateDomain;
  private readonly runPivotFn: typeof runSeedPivotSources;
  private readonly subscribers = new Set<Subscriber>();
  private readonly activeTasks = new Set<Promise<void>>();
  private readonly jobControllers = new Map<string, AbortController>();

  constructor(db: DatabaseAdapter, trustPositif: TrustPositifService, deps: JobManagerDeps = {}) {
    this.db = db;
    this.trustPositif = trustPositif;
    this.validateDomainFn = deps.validateDomainFn ?? validateDomain;
    this.runPivotFn = deps.runPivotFn ?? runSeedPivotSources;
  }

  setDb(db: DatabaseAdapter): void {
    this.db = db;
  }

  hasActiveJobs(): boolean {
    return this.activeTasks.size > 0;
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

  private async emitJob(jobId: string): Promise<void> {
    const job = await this.db.getJob(jobId);
    if (job) {
      this.emit({ type: 'job_update', job });
    }
  }

  private async emitCounts(): Promise<void> {
    this.emit({ type: 'stats_update', counts: await this.db.getQueueCounts() });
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

  async cancelJob(jobId: string): Promise<JobItem | null> {
    const job = await this.db.getJob(jobId);
    if (!job) return null;

    const controller = this.jobControllers.get(jobId);
    if (controller && !controller.signal.aborted) {
      controller.abort();
    }

    if (job.status === 'running') {
      await this.db.appendJobLog(jobId, 'Stop requested by user.');
      const updated = await this.db.updateJob(jobId, {
        status: 'cancelled',
        finished: true,
      });
      await this.emitJob(jobId);
      await this.emitCounts();
      return updated;
    }

    return job;
  }

  async startValidationJob(
    domainIds: number[],
    targetLabel = 'Bulk Validation'
  ): Promise<JobItem> {
    const id = crypto.randomUUID().slice(0, 8);
    const job = await this.db.createJob(id, 'validate', targetLabel, domainIds.length);
    await this.emitJob(id);

    const controller = new AbortController();
    this.jobControllers.set(id, controller);
    this.track(
      this.runValidationPool(id, domainIds, controller.signal).finally(() => {
        this.jobControllers.delete(id);
      })
    );
    return job;
  }

  async startPivotJob(input: StartPivotInput): Promise<JobItem> {
    const id = crypto.randomUUID().slice(0, 8);
    const job = await this.db.createJob(
      id,
      'pivot',
      input.seed,
      input.initialDomainIds?.length ?? 0
    );
    await this.emitJob(id);

    const controller = new AbortController();
    this.jobControllers.set(id, controller);
    this.track(
      this.runPivotPipeline(id, input, controller.signal).finally(() => {
        this.jobControllers.delete(id);
      })
    );
    return job;
  }

  async startTrustPositifSyncJob(sourceUrl: string): Promise<JobItem> {
    const id = crypto.randomUUID().slice(0, 8);
    const job = await this.db.createJob(id, 'trustpositif_sync', sourceUrl, 1);
    await this.emitJob(id);

    this.track(
      (async () => {
        try {
          await this.db.appendJobLog(id, `Downloading blocklist from ${sourceUrl}...`);
          await this.emitJob(id);
          const result = await this.trustPositif.syncBlocklist(sourceUrl);
          await this.db.appendJobLog(id, `Synced ${result.count} TrustPositif domains.`);
          await this.db.updateJob(id, {
            status: 'completed',
            processed_items: 1,
            found_new: result.count,
            finished: true,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await this.db.appendJobLog(id, `Sync failed: ${msg}`);
          await this.db.updateJob(id, {
            status: 'failed',
            error_message: msg,
            finished: true,
          });
        }
        await this.emitJob(id);
      })()
    );
    return job;
  }

  private resolveDeepConfig(
    settings: SettingsMap,
    override?: Partial<DeepPivotConfig>
  ): DeepPivotConfig {
    const clamp = (val: number | undefined, fallback: number, min: number, max: number) => {
      if (typeof val !== 'number' || Number.isNaN(val)) return fallback;
      return Math.min(Math.max(Math.trunc(val), min), max);
    };

    return {
      enabled: override?.enabled ?? settings.auto_pivot_default,
      max_depth: clamp(override?.max_depth, settings.auto_pivot_max_depth, 0, 20),
      max_domains: clamp(override?.max_domains, settings.auto_pivot_max_domains, 10, 5000),
      min_score_to_expand: clamp(
        override?.min_score_to_expand,
        settings.auto_pivot_min_score,
        0,
        100
      ),
      expand_priority_links: override?.expand_priority_links ?? true,
      expand_redirects: override?.expand_redirects ?? true,
      osint_delay_ms: clamp(override?.osint_delay_ms, settings.auto_pivot_osint_delay_ms, 200, 5000),
    };
  }

  private normalizePivotKey(seed: string): string {
    const norm = normalizeCandidate(seed, new Set());
    return norm.ok ? norm.normalized_domain : seed.trim().toLowerCase();
  }

  private async runPivotPipeline(
    jobId: string,
    input: StartPivotInput,
    signal: AbortSignal
  ): Promise<void> {
    try {
      const settings = await this.db.getSettings();
      const blacklistSet = await this.db.getBlacklistSet();
      const config = this.resolveDeepConfig(settings, input.deep);
      const dedupe = createPivotSessionDedupe();

      let totalNew = 0;
      let totalProcessed = 0;
      let totalDuplicates = 0;
      let totalTargets = input.initialDomainIds?.length ?? 0;

      const qualifiesForFullExpansion = (d: DomainItem): boolean =>
        d.health_status === 'alive' && d.confidence_score >= config.min_score_to_expand;

      const qualifiesForBridgeExpansion = (d: DomainItem): boolean => {
        if (d.health_status === 'alive' && config.expand_priority_links) {
          if (d.outbound_links.some((l) => l.priority)) return true;
        }
        if (config.expand_redirects) {
          for (const hop of d.redirect_chain) {
            const norm = normalizeCandidate(hop.url, blacklistSet);
            if (norm.ok && norm.normalized_domain !== d.normalized_domain) {
              return true;
            }
          }
          if (d.final_url) {
            const norm = normalizeCandidate(d.final_url, blacklistSet);
            if (norm.ok && norm.normalized_domain !== d.normalized_domain) {
              return true;
            }
          }
        }
        return false;
      };

      const depthLabel = config.max_depth === 0 ? '∞' : String(config.max_depth);
      const modeDesc = config.enabled
        ? `Deep Auto-Pivot (max_depth=${depthLabel}, max_domains=${config.max_domains}, min_score=${config.min_score_to_expand})`
        : '1-Hop Pivot';

      await this.db.appendJobLog(
        jobId,
        `Starting ${modeDesc} for "${input.seed}" [${input.sources.join(', ')}]`
      );
      await this.emitJob(jobId);

      let currentWave: PivotFrontierNode[] = [];

      if (input.initialDomainIds && input.initialDomainIds.length > 0) {
        await this.db.appendJobLog(
          jobId,
          `Hop 0: validating ${input.initialDomainIds.length} imported seed domain(s)...`
        );
        await this.emitJob(jobId);

        const initialValidated = await this.runValidationBatch(
          jobId,
          input.initialDomainIds,
          signal,
          () => totalProcessed,
          (delta) => {
            totalProcessed += delta;
          }
        );

        const queuedKeys = new Set<string>();
        for (const d of initialValidated) {
          if (queuedKeys.has(d.normalized_domain)) continue;
          const full = qualifiesForFullExpansion(d);
          const bridge = qualifiesForBridgeExpansion(d);
          if (full || bridge) {
            queuedKeys.add(d.normalized_domain);
            currentWave.push({
              seed: d.normalized_domain,
              normalizedDomain: d.normalized_domain,
              depth: 0,
              isRootSeed: true,
              alreadyValidatedHtml: true,
              osintAllowed: full,
              existingDomain: d,
              knownIp: d.ip_address,
              knownTitle: d.page_title,
              parentDomain: d.normalized_domain,
            });
          }
        }
      } else {
        const rawSeeds = input.seeds && input.seeds.length > 0 ? input.seeds : [input.seed];
        const seenRoots = new Set<string>();
        for (const raw of rawSeeds) {
          const trimmed = raw.trim();
          if (!trimmed) continue;
          const key = this.normalizePivotKey(trimmed);
          if (seenRoots.has(key)) continue;
          seenRoots.add(key);
          currentWave.push({
            seed: trimmed,
            normalizedDomain: key,
            depth: 0,
            isRootSeed: true,
            alreadyValidatedHtml: false,
            osintAllowed: true,
            knownIp: rawSeeds.length === 1 ? input.knownIp : null,
            knownTitle: rawSeeds.length === 1 ? input.knownTitle : null,
            parentDomain: trimmed,
          });
        }
      }

      while (currentWave.length > 0 && !signal.aborted) {
        const hop = currentWave[0]!.depth + 1;
        if (!config.enabled && hop > 1) break;
        if (config.enabled && config.max_depth > 0 && hop > config.max_depth) {
          await this.db.appendJobLog(jobId, `Reached max depth (${config.max_depth}). Stopping.`);
          break;
        }
        if (config.enabled && totalNew >= config.max_domains) {
          await this.db.appendJobLog(
            jobId,
            `Reached max domain limit (${config.max_domains}). Stopping.`
          );
          break;
        }

        const hopHeader = config.enabled
          ? `Hop ${hop}/${depthLabel}: pivoting ${currentWave.length} target(s)...`
          : `Hop 1: pivoting ${currentWave.length} target(s)...`;
        await this.db.appendJobLog(jobId, hopHeader);
        await this.emitJob(jobId);

        const waveNewIds: number[] = [];
        const traversedExisting: DomainItem[] = [];
        const traversedKeys = new Set<string>();

        for (const node of currentWave) {
          if (signal.aborted) break;
          if (config.enabled && totalNew >= config.max_domains) break;
          if (dedupe.pivotedDomains.has(node.normalizedDomain)) continue;
          dedupe.pivotedDomains.add(node.normalizedDomain);

          const nodeCandidates: PivotCandidate[] = [];
          const seenNodeDomains = new Set<string>();

          const addCandidate = (c: PivotCandidate) => {
            if (!seenNodeDomains.has(c.normalized_domain)) {
              seenNodeDomains.add(c.normalized_domain);
              nodeCandidates.push(c);
            }
          };

          if (node.existingDomain && input.sources.includes('html')) {
            const cached = extractCandidatesFromValidatedDomain(
              node.existingDomain,
              blacklistSet,
              config
            );
            for (const c of cached) addCandidate(c);
          }

          if (node.osintAllowed) {
            const osintSources = node.alreadyValidatedHtml
              ? input.sources.filter((s) => s !== 'html')
              : input.sources;

            if (osintSources.length > 0) {
              const res = await this.runPivotFn(
                node.seed,
                osintSources,
                {
                  apiKey: settings.urlscan_api_key,
                  knownIp: node.knownIp,
                  knownTitle: node.knownTitle,
                  dedupe,
                  osintDelayMs: config.osint_delay_ms,
                  signal,
                  isRootSeed: node.isRootSeed,
                },
                blacklistSet
              );

              for (const c of res.candidates) addCandidate(c);

              if (hop === 1) {
                for (const line of res.logs) {
                  await this.db.appendJobLog(jobId, line);
                }
              } else {
                for (const line of res.logs) {
                  if (res.candidates.length > 0 || /429|403|failed|error/i.test(line)) {
                    await this.db.appendJobLog(
                      jobId,
                      `[Hop ${hop} · ${node.normalizedDomain}] ${line}`
                    );
                  }
                }
              }
            }
          }

          for (const c of nodeCandidates) {
            if (signal.aborted) break;
            if (config.enabled && totalNew >= config.max_domains) break;

            const ins = await this.db.insertDomainIgnore({
              normalized_domain: c.normalized_domain,
              original_url: c.original_url,
              source_type: c.source_type,
              source_seed: input.seed,
              parent_domain: node.parentDomain ?? node.normalizedDomain,
              pivot_depth: hop,
            });

            if (ins.inserted && ins.id !== null) {
              waveNewIds.push(ins.id);
              totalNew++;
              totalTargets++;
            } else {
              totalDuplicates++;
              if (
                config.enabled &&
                !dedupe.pivotedDomains.has(c.normalized_domain) &&
                !traversedKeys.has(c.normalized_domain)
              ) {
                const existing = await this.db.getDomainByNormalized(c.normalized_domain);
                if (
                  existing &&
                  (qualifiesForFullExpansion(existing) || qualifiesForBridgeExpansion(existing))
                ) {
                  traversedKeys.add(c.normalized_domain);
                  traversedExisting.push(existing);
                }
              }
            }
          }
        }

        await this.db.updateJob(jobId, {
          total_items: totalTargets,
          found_new: totalNew,
          skipped_duplicate: totalDuplicates,
        });
        await this.db.appendJobLog(
          jobId,
          `Hop ${hop} discovery: +${waveNewIds.length} new domain(s) queued (total new: ${totalNew}, duplicates skipped: ${totalDuplicates}).`
        );
        await this.emitJob(jobId);
        await this.emitCounts();

        if (signal.aborted) break;

        const waveValidated =
          waveNewIds.length > 0
            ? await this.runValidationBatch(
                jobId,
                waveNewIds,
                signal,
                () => totalProcessed,
                (delta) => {
                  totalProcessed += delta;
                }
              )
            : [];

        if (!config.enabled || signal.aborted) break;

        if (config.max_depth > 0 && hop >= config.max_depth) {
          await this.db.appendJobLog(jobId, `Reached max depth (${config.max_depth}). Stopping.`);
          break;
        }
        if (totalNew >= config.max_domains) {
          await this.db.appendJobLog(
            jobId,
            `Reached max domain limit (${config.max_domains}). Stopping.`
          );
          break;
        }

        const nextWave: PivotFrontierNode[] = [];
        const nextQueuedKeys = new Set<string>();
        for (const d of [...waveValidated, ...traversedExisting]) {
          if (dedupe.pivotedDomains.has(d.normalized_domain)) continue;
          if (nextQueuedKeys.has(d.normalized_domain)) continue;

          const full = qualifiesForFullExpansion(d);
          const bridge = qualifiesForBridgeExpansion(d);
          if (full || bridge) {
            nextQueuedKeys.add(d.normalized_domain);
            nextWave.push({
              seed: d.normalized_domain,
              normalizedDomain: d.normalized_domain,
              depth: hop,
              isRootSeed: false,
              alreadyValidatedHtml: true,
              osintAllowed: full,
              existingDomain: d,
              knownIp: d.ip_address,
              knownTitle: d.page_title,
              parentDomain: d.normalized_domain,
            });
          }
        }

        currentWave = nextWave;
        if (currentWave.length === 0) {
          await this.db.appendJobLog(jobId, 'All branches exhausted — reached root domains.');
        }
      }

      if (signal.aborted) {
        await this.db.appendJobLog(jobId, `Stopped by user after ${totalNew} new domain(s).`);
        await this.db.updateJob(jobId, {
          status: 'cancelled',
          processed_items: totalProcessed,
          found_new: totalNew,
          skipped_duplicate: totalDuplicates,
          finished: true,
        });
      } else {
        await this.db.appendJobLog(
          jobId,
          `Pivot completed: ${totalNew} new domain(s) discovered, ${totalDuplicates} duplicate(s) skipped.`
        );
        await this.db.updateJob(jobId, {
          status: 'completed',
          processed_items: totalProcessed,
          found_new: totalNew,
          skipped_duplicate: totalDuplicates,
          finished: true,
        });
      }
      await this.emitJob(jobId);
      await this.emitCounts();
    } catch (err) {
      if (signal.aborted) {
        await this.db.updateJob(jobId, { status: 'cancelled', finished: true });
        await this.emitJob(jobId);
        await this.emitCounts();
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      await this.db.appendJobLog(jobId, `Pivot error: ${msg}`);
      await this.db.updateJob(jobId, {
        status: 'failed',
        error_message: msg,
        finished: true,
      });
      await this.emitJob(jobId);
    }
  }

  private async runValidationBatch(
    jobId: string,
    domainIds: number[],
    signal: AbortSignal | undefined,
    getTotalProcessed: () => number,
    addProcessed: (delta: number) => void
  ): Promise<DomainItem[]> {
    if (domainIds.length === 0) return [];

    const settings = await this.db.getSettings();
    const keywords = await this.db.listKeywords(true);
    const blacklistSet = await this.db.getBlacklistSet();
    const concurrency = Math.max(1, settings.concurrency);

    let index = 0;
    const validatedItems: DomainItem[] = [];

    const worker = async () => {
      while (index < domainIds.length && !signal?.aborted) {
        const currentIdx = index++;
        const domainId = domainIds[currentIdx];
        if (domainId === undefined) break;

        const row = await this.db.getDomainById(domainId);
        if (!row) {
          addProcessed(1);
          continue;
        }

        await this.db.markDomainChecking(domainId);
        try {
          const result = await this.validateDomainFn(row, {
            settings,
            keywords,
            blacklistSet,
            trustPositif: this.trustPositif,
          });
          const updated = await this.db.updateDomainValidation(domainId, result);
          if (updated) {
            validatedItems.push(updated);
            this.emit({ type: 'domain_update', domain: updated });
          }
        } catch (err) {
          const updated = await this.db.updateDomainValidation(domainId, {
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
            validatedItems.push(updated);
            this.emit({ type: 'domain_update', domain: updated });
          }
        }

        addProcessed(1);
        const totalDone = getTotalProcessed();
        if (totalDone % 3 === 0 || index >= domainIds.length) {
          await this.db.updateJob(jobId, { processed_items: totalDone });
          await this.emitJob(jobId);
          await this.emitCounts();
        }
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, domainIds.length) }, () => worker());
    await Promise.all(workers);

    await this.db.updateJob(jobId, { processed_items: getTotalProcessed() });
    await this.emitJob(jobId);
    await this.emitCounts();

    return validatedItems;
  }

  private async runValidationPool(
    jobId: string,
    domainIds: number[],
    signal?: AbortSignal
  ): Promise<void> {
    if (domainIds.length === 0) {
      await this.db.updateJob(jobId, { status: 'completed', finished: true });
      await this.emitJob(jobId);
      await this.emitCounts();
      return;
    }

    let processed = 0;
    await this.runValidationBatch(
      jobId,
      domainIds,
      signal,
      () => processed,
      (delta) => {
        processed += delta;
      }
    );

    if (signal?.aborted) {
      await this.db.appendJobLog(
        jobId,
        `Validation stopped by user (${processed}/${domainIds.length}).`
      );
      await this.db.updateJob(jobId, {
        status: 'cancelled',
        processed_items: processed,
        finished: true,
      });
    } else {
      await this.db.appendJobLog(
        jobId,
        `Validation finished (${processed}/${domainIds.length} domains).`
      );
      await this.db.updateJob(jobId, {
        status: 'completed',
        processed_items: processed,
        finished: true,
      });
    }
    await this.emitJob(jobId);
    await this.emitCounts();
  }
}
