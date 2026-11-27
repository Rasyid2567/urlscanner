import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Activity,
  Check,
  ChevronDown,
  ChevronRight,
  Crosshair,
  FileUp,
  Layers,
  Play,
  Square,
  Upload,
} from 'lucide-react';
import { api } from '../api/client';
import type { ToastMessage } from '../components/Toast';
import { useI18n } from '../hooks/useI18n';
import type { IngestBulkResult, JobItem, PivotSource } from '../types';

interface IntakePageProps {
  jobs: JobItem[];
  onJobStarted: () => void;
  onCancelJob: (jobId: string) => void;
  notify: (text: string, tone?: ToastMessage['tone']) => void;
}

export function IntakePage({ jobs, onJobStarted, onCancelJob, notify }: IntakePageProps) {
  const { t } = useI18n();
  const [seed, setSeed] = useState('');
  const [sources, setSources] = useState<PivotSource[]>(['crtsh', 'urlscan', 'html']);
  const [deepEnabled, setDeepEnabled] = useState(true);
  const [maxDepth, setMaxDepth] = useState(5);
  const [maxDomains, setMaxDomains] = useState(500);
  const [minScore, setMinScore] = useState(25);
  const [pivotBusy, setPivotBusy] = useState(false);

  const [rawText, setRawText] = useState('');
  const [bulkAutoPivot, setBulkAutoPivot] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState<IngestBulkResult | null>(null);
  const [expandedJobs, setExpandedJobs] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let active = true;
    api
      .getSettings()
      .then((res) => {
        if (!active) return;
        setDeepEnabled(res.settings.auto_pivot_default);
        setMaxDepth(res.settings.auto_pivot_max_depth);
        setMaxDomains(res.settings.auto_pivot_max_domains);
        setMinScore(res.settings.auto_pivot_min_score);
      })
      .catch(() => {
        // Keep defaults
      });
    return () => {
      active = false;
    };
  }, []);

  const toggleSource = (src: PivotSource) => {
    setSources((prev) => (prev.includes(src) ? prev.filter((s) => s !== src) : [...prev, src]));
  };

  const isJobExpanded = (job: JobItem) =>
    expandedJobs[job.id] !== undefined ? expandedJobs[job.id] : job.status === 'running';

  const toggleJobExpanded = (jobId: string, current: boolean) => {
    setExpandedJobs((prev) => ({ ...prev, [jobId]: !current }));
  };

  const handlePivotSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!seed.trim()) return;
    if (sources.length === 0) {
      notify(t('pivotNeedSource'), 'error');
      return;
    }
    setPivotBusy(true);
    try {
      const res = await api.startPivot({
        seed: seed.trim(),
        sources,
        deep: {
          enabled: deepEnabled,
          max_depth: maxDepth,
          max_domains: maxDomains,
          min_score_to_expand: minScore,
        },
      });
      notify(`${t('toastPivotStarted')} "${res.job.target}"`, 'success');
      setSeed('');
      onJobStarted();
    } catch (err) {
      notify(err instanceof Error ? err.message : t('toastPivotFailed'), 'error');
    } finally {
      setPivotBusy(false);
    }
  };

  const handleBulkSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!rawText.trim()) return;
    setBulkBusy(true);
    try {
      const res = await api.ingestBulkText(rawText, undefined, bulkAutoPivot);
      setBulkResult(res);
      notify(
        `${t('toastImportDone')} ${res.inserted} ${t('bulkStatNew')}, ${res.duplicates} ${t('bulkStatDup')}`,
        'success'
      );
      if (res.inserted > 0) setRawText('');
      onJobStarted();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Import failed', 'error');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBulkBusy(true);
    try {
      const res = await api.ingestBulkFile(file, '', bulkAutoPivot);
      setBulkResult(res);
      notify(`${t('toastFileImported')} ${file.name} (${res.inserted} ${t('bulkStatNew')})`, 'success');
      onJobStarted();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to read file', 'error');
    } finally {
      setBulkBusy(false);
      e.target.value = '';
    }
  };

  const sourceItems: Array<{ id: PivotSource; title: string; desc: string }> = [
    { id: 'crtsh', title: t('srcCrtshTitle'), desc: t('srcCrtshDesc') },
    { id: 'urlscan', title: t('srcUrlscanTitle'), desc: t('srcUrlscanDesc') },
    { id: 'html', title: t('srcHtmlTitle'), desc: t('srcHtmlDesc') },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-2">
        {/* Seed Pivoting Card */}
        <form
          onSubmit={(e) => void handlePivotSubmit(e)}
          className="panel flex flex-col justify-between p-6"
        >
          <div className="space-y-5">
            <div className="flex items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-[10px] border border-[var(--rule)] bg-[var(--ground)] text-[var(--brand-500)]">
                <Crosshair size={17} />
              </div>
              <div className="min-w-0">
                <h2 className="text-[15px] font-semibold text-[var(--text)]">
                  {t('pivotCardTitle')}
                </h2>
                <p className="mt-0.5 text-[12.5px] leading-relaxed text-[var(--muted)]">
                  {t('pivotCardDesc')}
                </p>
              </div>
            </div>

            <div>
              <label
                htmlFor="seed-input"
                className="mb-1.5 block text-[12.5px] font-medium text-[var(--muted)]"
              >
                {t('pivotInputLabel')}
              </label>
              <input
                id="seed-input"
                type="text"
                value={seed}
                onChange={(e) => setSeed(e.target.value)}
                placeholder={t('pivotInputPlaceholder')}
                className="control-input h-10 w-full text-[13.5px]"
              />
            </div>

            <div className="space-y-2">
              <div className="text-[12.5px] font-medium text-[var(--muted)]">
                {t('pivotSourcesLabel')}
              </div>
              <div className="space-y-2">
                {sourceItems.map((item) => {
                  const active = sources.includes(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => toggleSource(item.id)}
                      aria-pressed={active}
                      className={`flex w-full items-start gap-3 rounded-[10px] border px-3.5 py-2.5 text-left transition-colors ${
                        active
                          ? 'border-[var(--brand-500)]/45 bg-[var(--active)]'
                          : 'border-[var(--rule)] bg-[var(--ground)] hover:border-[var(--border)]'
                      }`}
                    >
                      <span
                        className={`mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-[6px] transition-colors ${
                          active
                            ? 'bg-[var(--primary)] text-white'
                            : 'border border-[var(--input-border)] bg-[var(--input-bg)] text-transparent'
                        }`}
                      >
                        <Check size={12} strokeWidth={2.5} />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[13px] font-medium text-[var(--text)]">
                          {item.title}
                        </span>
                        <span className="mt-0.5 block text-[12px] leading-snug text-[var(--muted)]">
                          {item.desc}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2.5 rounded-[10px] border border-[var(--rule)] bg-[var(--ground)] p-3.5">
              <button
                type="button"
                onClick={() => setDeepEnabled((v) => !v)}
                aria-pressed={deepEnabled}
                className="flex w-full items-start gap-3 text-left"
              >
                <span
                  className={`mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-[6px] transition-colors ${
                    deepEnabled
                      ? 'bg-[var(--primary)] text-white'
                      : 'border border-[var(--input-border)] bg-[var(--input-bg)] text-transparent'
                  }`}
                >
                  <Check size={12} strokeWidth={2.5} />
                </span>
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium text-[var(--text)]">
                    {t('pivotRecursiveLabel')}
                  </span>
                  <span className="mt-0.5 block text-[11.5px] leading-snug text-[var(--muted)]">
                    {t('pivotRecursiveHint')}
                  </span>
                </span>
              </button>

              {deepEnabled && (
                <div className="grid grid-cols-3 gap-2.5 border-t border-[var(--rule)] pt-2.5">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--muted)]">
                      {t('pivotMaxDepthLabel')}
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={20}
                      value={maxDepth}
                      onChange={(e) => {
                        const n = Number.parseInt(e.target.value, 10);
                        setMaxDepth(Number.isNaN(n) ? 0 : Math.min(Math.max(n, 0), 20));
                      }}
                      className="control-input mono num h-8 w-full text-[12px]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--muted)]">
                      {t('pivotMaxDomainsLabel')}
                    </label>
                    <input
                      type="number"
                      min={10}
                      max={5000}
                      step={10}
                      value={maxDomains}
                      onChange={(e) => {
                        const n = Number.parseInt(e.target.value, 10);
                        setMaxDomains(Number.isNaN(n) ? 10 : Math.min(Math.max(n, 10), 5000));
                      }}
                      className="control-input mono num h-8 w-full text-[12px]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--muted)]">
                      {t('pivotMinScoreLabel')}
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={minScore}
                      onChange={(e) => {
                        const n = Number.parseInt(e.target.value, 10);
                        setMinScore(Number.isNaN(n) ? 0 : Math.min(Math.max(n, 0), 100));
                      }}
                      className="control-input mono num h-8 w-full text-[12px]"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="mt-5 flex items-center justify-end border-t border-[var(--rule)] pt-4">
            <button type="submit" disabled={pivotBusy || !seed.trim()} className="btn-primary">
              <Crosshair size={15} />
              {pivotBusy ? t('btnStarting') : t('btnStartPivot')}
            </button>
          </div>
        </form>

        {/* Bulk Import Card */}
        <form
          onSubmit={(e) => void handleBulkSubmit(e)}
          className="panel flex flex-col justify-between p-6"
        >
          <div className="flex flex-1 flex-col space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-[10px] border border-[var(--rule)] bg-[var(--ground)] text-[var(--brand-500)]">
                  <Layers size={17} />
                </div>
                <div className="min-w-0">
                  <h2 className="text-[15px] font-semibold text-[var(--text)]">
                    {t('bulkCardTitle')}
                  </h2>
                  <p className="mt-0.5 text-[12.5px] leading-relaxed text-[var(--muted)]">
                    {t('bulkCardDesc')}
                  </p>
                </div>
              </div>
              <label className="btn-secondary h-9 shrink-0 cursor-pointer">
                <FileUp size={14} />
                {t('btnUploadFile')}
                <input
                  type="file"
                  accept=".txt,.csv,.log"
                  onChange={(e) => void handleFileUpload(e)}
                  className="hidden"
                />
              </label>
            </div>

            <textarea
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              rows={8}
              placeholder={`https://www.example88.com/register?ref=1\nhttps://amp-site.pages.dev/amp/\nhttp://m.mirror777.net/login`}
              className="control-textarea mono min-h-[218px] w-full flex-1 resize-y"
            />

            {bulkResult && (
              <div className="panel-section grid grid-cols-4 divide-x divide-[var(--rule)] py-2.5 text-center">
                <div>
                  <div className="text-[11px] text-[var(--muted)]">{t('bulkStatNew')}</div>
                  <div
                    className="num mono text-[14px] font-semibold"
                    style={{ color: 'var(--positive)' }}
                  >
                    {bulkResult.inserted}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--muted)]">{t('bulkStatDup')}</div>
                  <div className="num mono text-[14px] font-semibold text-[var(--text)]">
                    {bulkResult.duplicates}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--muted)]">{t('bulkStatBlacklist')}</div>
                  <div className="num mono text-[14px] font-semibold text-[var(--muted)]">
                    {bulkResult.blacklisted}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--muted)]">{t('bulkStatInvalid')}</div>
                  <div className="num mono text-[14px] font-semibold text-[var(--muted)]">
                    {bulkResult.invalid}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--rule)] pt-4">
            <label className="flex cursor-pointer items-center gap-2 text-[12.5px] text-[var(--muted)]">
              <input
                type="checkbox"
                checked={bulkAutoPivot}
                onChange={(e) => setBulkAutoPivot(e.target.checked)}
                className="h-4 w-4 accent-[var(--accent)]"
              />
              <span>{t('bulkAutoPivotLabel')}</span>
            </label>
            <button type="submit" disabled={bulkBusy || !rawText.trim()} className="btn-primary">
              {bulkBusy ? <Upload size={15} /> : <Play size={15} />}
              {bulkBusy ? t('btnProcessing') : t('btnImportValidate')}
            </button>
          </div>
        </form>
      </div>

      {/* Collapsible Job History & Progress */}
      <section className="panel overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--rule)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Activity size={15} className="text-[var(--brand-500)]" />
            <h2 className="text-[14.5px] font-semibold text-[var(--text)]">{t('jobsTitle')}</h2>
          </div>
          {jobs.length > 0 && (
            <span className="num rounded-md bg-[var(--surface-2)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--muted)]">
              {jobs.slice(0, 12).length}
            </span>
          )}
        </div>

        {jobs.length === 0 ? (
          <div className="px-5 py-8 text-center text-[13px] text-[var(--muted)]">
            {t('jobsEmpty')}
          </div>
        ) : (
          <div className="divide-y divide-[var(--rule)]">
            {jobs.slice(0, 12).map((job) => {
              const expanded = isJobExpanded(job);
              return (
                <div key={job.id}>
                  <button
                    type="button"
                    onClick={() => toggleJobExpanded(job.id, expanded)}
                    aria-expanded={expanded}
                    className="flex w-full items-center justify-between gap-4 px-5 py-3.5 text-left transition-colors hover:bg-[var(--surface-2)]/40"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {expanded ? (
                        <ChevronDown size={15} className="shrink-0 text-[var(--faint)]" />
                      ) : (
                        <ChevronRight size={15} className="shrink-0 text-[var(--faint)]" />
                      )}
                      <span
                        className={`inline-block size-2 shrink-0 rounded-full ${
                          job.status === 'running' ? 'animate-pulse' : ''
                        }`}
                        style={{
                          backgroundColor:
                            job.status === 'running'
                              ? 'var(--accent)'
                              : job.status === 'completed'
                                ? 'var(--positive)'
                                : job.status === 'cancelled'
                                  ? 'var(--warning)'
                                  : 'var(--negative)',
                        }}
                      />
                      <span className="shrink-0 rounded-md bg-[var(--surface-2)] px-2 py-0.5 text-[11px] font-semibold tracking-wide text-[var(--text)]">
                        {job.job_type.toUpperCase()}
                      </span>
                      {job.status === 'cancelled' && (
                        <span className="shrink-0 rounded-md bg-[var(--surface-2)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--muted)]">
                          {t('jobCancelled')}
                        </span>
                      )}
                      <span className="mono truncate text-[13px] font-medium text-[var(--text)]">
                        {job.target || '—'}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-2 text-[12px]">
                      <span className="mono num hidden items-center rounded-md border border-[var(--rule)] bg-[var(--ground)] px-2 py-0.5 text-[11.5px] text-[var(--muted)] sm:inline-flex">
                        {job.processed_items}/{job.total_items}
                      </span>
                      <span
                        className="mono num hidden items-center rounded-md border border-[var(--rule)] bg-[var(--ground)] px-2 py-0.5 text-[11.5px] sm:inline-flex"
                        style={{
                          color: job.found_new > 0 ? 'var(--positive)' : 'var(--muted)',
                        }}
                      >
                        +{job.found_new} {t('jobNew')}
                      </span>
                      <span className="mono num hidden items-center rounded-md border border-[var(--rule)] bg-[var(--ground)] px-2 py-0.5 text-[11.5px] text-[var(--muted)] sm:inline-flex">
                        {job.skipped_duplicate} {t('jobDup')}
                      </span>
                      {job.logs.length > 0 && (
                        <span className="num text-[11.5px] text-[var(--faint)]">
                          {job.logs.length} {t('jobLogs')}
                        </span>
                      )}
                      {job.status === 'running' && (
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation();
                            onCancelJob(job.id);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              e.stopPropagation();
                              onCancelJob(job.id);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--negative)]/40 bg-[var(--negative)]/10 px-2 py-0.5 text-[11px] font-semibold text-[var(--negative)] hover:bg-[var(--negative)]/20"
                        >
                          <Square size={9} fill="currentColor" />
                          {t('btnStopJob')}
                        </span>
                      )}
                    </div>
                  </button>

                  {expanded && job.logs.length > 0 && (
                    <div className="px-5 pt-0.5 pb-4">
                      <div className="mono max-h-44 space-y-1 overflow-y-auto rounded-[10px] border border-[var(--rule)] bg-[var(--input-bg)] px-3.5 py-2.5 text-[11.5px] leading-relaxed text-[var(--muted)]">
                        {job.logs.map((line, idx) => (
                          <div key={idx} className="break-words">
                            {line}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
