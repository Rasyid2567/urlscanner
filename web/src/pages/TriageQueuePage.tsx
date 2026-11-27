import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Crosshair,
  Download,
  ExternalLink,
  Keyboard,
  Plus,
  Search,
  ShieldAlert,
} from 'lucide-react';
import { api } from '../api/client';
import { DomainDetailDrawer } from '../components/DomainDetailDrawer';
import { ScoreBadge } from '../components/ScoreBadge';
import type { ToastMessage } from '../components/Toast';
import { useI18n } from '../hooks/useI18n';
import { useKeyboardTriage } from '../hooks/useKeyboardTriage';
import type { DomainItem, QueueCounts, TriageStatus } from '../types';

interface TriageQueuePageProps {
  counts: QueueCounts | null;
  onCountsUpdate: (counts: QueueCounts) => void;
  refreshTick: number;
  onGoIntake: () => void;
  onGoArchiveManual: () => void;
  onPivot: (domain: DomainItem) => void;
  onRecheck: (domain: DomainItem) => void;
  notify: (text: string, tone?: ToastMessage['tone']) => void;
}

export function TriageQueuePage({
  counts: liveCounts,
  onCountsUpdate,
  refreshTick,
  onGoIntake,
  onGoArchiveManual,
  onPivot,
  onRecheck,
  notify,
}: TriageQueuePageProps) {
  const { t } = useI18n();
  const [items, setItems] = useState<DomainItem[]>([]);
  const [total, setTotal] = useState(0);
  const [localCounts, setLocalCounts] = useState<QueueCounts | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [triageFilter, setTriageFilter] = useState<string>('');
  const [minScore, setMinScore] = useState<number>(0);
  const [sort, setSort] = useState<'confidence_desc' | 'newest' | 'domain_asc'>('confidence_desc');

  const [selectedIdx, setSelectedIdx] = useState(0);
  const [drawerDomain, setDrawerDomain] = useState<DomainItem | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);

  const counts = liveCounts ?? localCounts;

  const fetchList = useCallback(async () => {
    try {
      setError(null);
      const res = await api.listDomains({
        view: 'queue',
        triage_status: triageFilter,
        min_score: minScore,
        search,
        sort,
        limit: 200,
      });
      setItems(res.items);
      setTotal(res.total);
      setLocalCounts(res.counts);
      onCountsUpdate(res.counts);
      setSelectedIdx((prev) => (res.items.length === 0 ? 0 : Math.min(prev, res.items.length - 1)));
      setDrawerDomain((cur) => {
        if (!cur) return null;
        return res.items.find((x) => x.id === cur.id) ?? cur;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : t('errLoadQueue'));
    } finally {
      setLoading(false);
    }
  }, [triageFilter, minScore, search, sort, onCountsUpdate, t]);

  useEffect(() => {
    void fetchList();
  }, [fetchList, refreshTick]);

  const handleCopyAndClaim = useCallback(
    async (domain: DomainItem) => {
      try {
        const res = await api.claimDomain(domain.id);
        let copied = false;
        try {
          await navigator.clipboard.writeText(res.copy_text);
          copied = true;
        } catch {
          copied = false;
        }
        setItems((prev) => prev.map((d) => (d.id === domain.id ? res.domain : d)));
        setLocalCounts(res.counts);
        onCountsUpdate(res.counts);
        setDrawerDomain((cur) => (cur?.id === domain.id ? res.domain : cur));
        setCopiedId(domain.id);
        setTimeout(() => setCopiedId((id) => (id === domain.id ? null : id)), 1500);
        notify(
          copied
            ? `${t('toastCopiedMarked')} ${res.copy_text}`
            : `${t('toastMarkedOnly')} ${res.copy_text}`,
          'success'
        );
      } catch (err) {
        notify(err instanceof Error ? err.message : t('toastMarkFailed'), 'error');
      }
    },
    [notify, onCountsUpdate, t]
  );

  const handleStatusChange = useCallback(
    async (id: number, status: TriageStatus) => {
      try {
        const res = await api.updateDomain(id, { triage_status: status });
        setItems((prev) => prev.map((d) => (d.id === id ? res.domain : d)));
        setLocalCounts(res.counts);
        onCountsUpdate(res.counts);
        setDrawerDomain((cur) => (cur?.id === id ? res.domain : cur));
        notify(`${res.domain.normalized_domain} → ${status}`);
      } catch (err) {
        notify(err instanceof Error ? err.message : t('toastStatusFailed'), 'error');
      }
    },
    [notify, onCountsUpdate, t]
  );

  const handleQueueOutbound = async (url: string, parentDomain: string) => {
    try {
      const res = await api.ingestBulkText(url, parentDomain);
      notify(
        res.inserted > 0
          ? `${t('toastLinkQueued')} ${res.inserted}`
          : t('toastLinkSkipped')
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : t('toastLinkFailed'), 'error');
    }
  };

  useKeyboardTriage({
    enabled: drawerDomain === null,
    itemCount: items.length,
    selectedIndex: selectedIdx,
    onSelectIndex: setSelectedIdx,
    onCopyClaim: () => {
      const target = items[selectedIdx];
      if (target) void handleCopyAndClaim(target);
    },
    onOpenTab: () => {
      const target = items[selectedIdx];
      if (target) {
        window.open(
          target.final_url || `https://${target.normalized_domain}`,
          '_blank',
          'noopener,noreferrer'
        );
      }
    },
    onSetStatus: (st) => {
      const target = items[selectedIdx];
      if (target) void handleStatusChange(target.id, st);
    },
    onOpenDetail: () => {
      const target = items[selectedIdx];
      if (target) setDrawerDomain(target);
    },
    onToggleHelp: () => setShowShortcuts((s) => !s),
  });

  const filterTabs: Array<{ value: string; label: string; count: number }> = [
    { value: '', label: t('tabAll'), count: counts?.queue_total ?? 0 },
    { value: 'new', label: t('summaryNew'), count: counts?.new_count ?? 0 },
    { value: 'claimed', label: t('summaryInProgress'), count: counts?.claimed_count ?? 0 },
    { value: 'submitted', label: t('summarySubmitted'), count: counts?.submitted_count ?? 0 },
    { value: 'valid', label: t('summaryValid'), count: counts?.valid_count ?? 0 },
  ];

  const currentQuery = { view: 'queue' as const, triage_status: triageFilter, min_score: minScore, search };

  return (
    <div className="space-y-5">
      {/* Toolbar Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowShortcuts((s) => !s)}
            className="btn-secondary"
            title={`${t('btnShortcut')} (?)`}
          >
            <Keyboard size={15} />
            <span className="hidden sm:inline">{t('btnShortcut')}</span>
          </button>
          <a href={api.exportUrl('txt', currentQuery)} className="btn-secondary" download>
            <Download size={14} />
            TXT
          </a>
          <a href={api.exportUrl('csv', currentQuery)} className="btn-secondary" download>
            <Download size={14} />
            CSV
          </a>
        </div>

        <button type="button" onClick={onGoIntake} className="btn-primary">
          <Plus size={15} />
          {t('btnPivotImport')}
        </button>
      </div>

      {/* Shortcut Strip */}
      {showShortcuts && (
        <div className="panel flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2.5 text-[12.5px] text-[var(--muted)]">
          <span>
            <kbd className="mono rounded border border-[var(--border)] bg-[var(--ground)] px-1.5 py-0.5 text-[11px] text-[var(--text)]">
              j / k
            </kbd>{' '}
            {t('scMove')}
          </span>
          <span>
            <kbd className="mono rounded border border-[var(--border)] bg-[var(--ground)] px-1.5 py-0.5 text-[11px] text-[var(--text)]">
              c
            </kbd>{' '}
            {t('scCopyMark')}
          </span>
          <span>
            <kbd className="mono rounded border border-[var(--border)] bg-[var(--ground)] px-1.5 py-0.5 text-[11px] text-[var(--text)]">
              o
            </kbd>{' '}
            {t('scOpenTab')}
          </span>
          <span>
            <kbd className="mono rounded border border-[var(--border)] bg-[var(--ground)] px-1.5 py-0.5 text-[11px] text-[var(--text)]">
              s / v / d / r
            </kbd>{' '}
            {t('scStatus')}
          </span>
          <span>
            <kbd className="mono rounded border border-[var(--border)] bg-[var(--ground)] px-1.5 py-0.5 text-[11px] text-[var(--text)]">
              Enter
            </kbd>{' '}
            {t('scDetail')}
          </span>
        </div>
      )}

      {/* Error State */}
      {error && (
        <div className="panel flex items-center justify-between px-4 py-3 text-[13px]">
          <span style={{ color: 'var(--negative)' }}>{error}</span>
          <button
            type="button"
            onClick={() => void fetchList()}
            className="btn-secondary h-7 text-[12px]"
          >
            {t('retry')}
          </button>
        </div>
      )}

      {/* Unified Workspace Card */}
      <div className="panel overflow-hidden">
        {/* Inline Status Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 pt-2">
          <div className="flex max-w-full min-w-0 items-center gap-1 overflow-x-auto">
            {filterTabs.map((tab) => {
              const active = triageFilter === tab.value;
              return (
                <button
                  key={tab.value || 'all'}
                  type="button"
                  onClick={() => setTriageFilter(tab.value)}
                  className={`relative flex shrink-0 items-center gap-1.5 px-3 py-2.5 text-[13px] transition-colors ${
                    active
                      ? 'font-medium text-[var(--text)]'
                      : 'text-[var(--muted)] hover:text-[var(--text)]'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="num rounded bg-[var(--raised)] px-1.5 py-0.5 text-[11px] text-[var(--muted)]">
                    {tab.count}
                  </span>
                  {active && (
                    <span className="absolute bottom-0 left-2 right-2 h-[2px] rounded-full bg-[var(--accent)]" />
                  )}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onGoArchiveManual}
            className="mb-1.5 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] text-[var(--muted)] transition-colors hover:bg-[var(--raised)] hover:text-[var(--text)]"
          >
            <ShieldAlert size={13} />
            <span>{t('summaryManual')}</span>
            <span className="num font-medium text-[var(--text)]">{counts?.manual_count ?? 0}</span>
          </button>
        </div>

        {/* Search & Secondary Controls */}
        <div className="flex flex-wrap items-center gap-2.5 border-b border-[var(--rule)] px-4 py-3">
          <div className="relative min-w-[220px] flex-1">
            <Search
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--faint)]"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('searchQueuePlaceholder')}
              className="control-input w-full pl-8"
            />
          </div>

          <select
            value={String(minScore)}
            onChange={(e) => setMinScore(Number(e.target.value))}
            className="control-select"
            aria-label={t('colScore')}
          >
            <option value="0">{t('allScores')}</option>
            <option value="40">{t('score40')}</option>
            <option value="70">{t('score70')}</option>
          </select>

          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as typeof sort)}
            className="control-select"
            aria-label={t('sortHighestScore')}
          >
            <option value="confidence_desc">{t('sortHighestScore')}</option>
            <option value="newest">{t('sortNewest')}</option>
            <option value="domain_asc">{t('sortDomainAsc')}</option>
          </select>
        </div>

        {/* Clean Table */}
        {loading ? (
          <div className="divide-y divide-[var(--rule)]">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="flex items-center justify-between px-4 py-4">
                <div className="h-4 w-60 rounded bg-[var(--raised)]" />
                <div className="h-4 w-28 rounded bg-[var(--raised)]" />
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-[14px] font-medium text-[var(--text)]">{t('emptyQueueTitle')}</p>
            <p className="mt-1 text-[13px] text-[var(--muted)]">{t('emptyQueueSubtitle')}</p>
            <button type="button" onClick={onGoIntake} className="btn-primary mt-4">
              <Plus size={15} />
              {t('emptyQueueCta')}
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--rule)] text-[12px] font-medium text-[var(--muted)]">
                  <th className="px-4 py-2.5 font-medium">{t('colDomainTitle')}</th>
                  <th className="px-3 py-2.5 text-right font-medium">{t('colScore')}</th>
                  <th className="hidden px-3 py-2.5 font-medium lg:table-cell">{t('colSignals')}</th>
                  <th className="px-3 py-2.5 font-medium">{t('colStatus')}</th>
                  <th className="px-4 py-2.5 text-right font-medium">{t('colActions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--rule)]">
                {items.map((item, idx) => {
                  const isSelected = idx === selectedIdx;
                  const targetHref = item.final_url || `https://${item.normalized_domain}`;
                  const isCopied = copiedId === item.id;

                  return (
                    <tr
                      key={item.id}
                      onClick={() => setSelectedIdx(idx)}
                      className={`transition-colors hover:bg-[var(--raised)]/70 ${
                        isSelected ? 'bg-[var(--raised)]/70' : ''
                      }`}
                      style={isSelected ? { boxShadow: 'inset 3px 0 0 var(--accent)' } : undefined}
                    >
                      <td className="max-w-[360px] px-4 py-3.5 align-middle">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedIdx(idx);
                            setDrawerDomain(item);
                          }}
                          className="block w-full text-left"
                        >
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[13.5px] font-medium tracking-[-0.01em] text-[var(--text)]">
                              {item.normalized_domain}
                            </span>
                            {item.http_status && (
                              <span className="num text-[11.5px] text-[var(--faint)]">
                                {item.http_status}
                              </span>
                            )}
                            {item.pivot_depth > 0 && (
                              <span className="num rounded bg-[var(--raised)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--muted)]">
                                H{item.pivot_depth}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 truncate text-[12.5px] text-[var(--muted)]">
                            {item.page_title || item.detection_notes || t('noTitle')}
                          </div>
                        </button>
                      </td>

                      <td className="px-3 py-3.5 text-right align-middle">
                        <ScoreBadge score={item.confidence_score} />
                      </td>

                      <td className="hidden px-3 py-3.5 align-middle lg:table-cell">
                        <div className="flex flex-wrap gap-1.5">
                          {item.matched_keywords.slice(0, 3).map((kw, ki) => (
                            <span
                              key={`${kw.keyword}-${ki}`}
                              className="rounded-md bg-[var(--raised)] px-2 py-0.5 text-[11.5px] text-[var(--muted)]"
                            >
                              {kw.keyword}
                            </span>
                          ))}
                          {item.matched_keywords.length === 0 && (
                            <span className="text-[12px] text-[var(--faint)]">—</span>
                          )}
                        </div>
                      </td>

                      <td className="px-3 py-3.5 align-middle" onClick={(e) => e.stopPropagation()}>
                        <select
                          value={item.triage_status}
                          onChange={(e) =>
                            void handleStatusChange(item.id, e.target.value as TriageStatus)
                          }
                          aria-label={`Status ${item.normalized_domain}`}
                          className="control-select h-[30px] pl-2.5 pr-7 text-[12px]"
                        >
                          <option value="new">{t('statusNew')}</option>
                          <option value="claimed">{t('statusClaimed')}</option>
                          <option value="submitted">{t('statusSubmitted')}</option>
                          <option value="valid">{t('statusValid')}</option>
                          <option value="duplicate">{t('statusDuplicate')}</option>
                          <option value="rejected">{t('statusRejected')}</option>
                        </select>
                      </td>

                      <td
                        className="px-4 py-3.5 text-right align-middle"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => void handleCopyAndClaim(item)}
                            className={`btn-row-action ${isCopied ? 'is-copied' : ''}`}
                            title={t('titleCopyMark')}
                          >
                            {isCopied ? <Check size={13} /> : <Copy size={13} />}
                            <span>{isCopied ? t('btnCopied') : t('btnCopyMark')}</span>
                          </button>

                          <a
                            href={targetHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn-ghost w-[30px] px-0"
                            title={t('titleOpenTab')}
                            aria-label={`${t('drawerOpenTab')} ${item.normalized_domain}`}
                          >
                            <ExternalLink size={14} />
                          </a>

                          <button
                            type="button"
                            onClick={() => onPivot(item)}
                            className="btn-ghost w-[30px] px-0"
                            title={t('titlePivotRow')}
                            aria-label={`${t('drawerPivot')} ${item.normalized_domain}`}
                          >
                            <Crosshair size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {total > items.length && (
        <div className="text-right text-[12px] text-[var(--muted)]">
          {t('showingOf')} {items.length} {t('of')} {total} {t('domainsNoun')}
        </div>
      )}

      <DomainDetailDrawer
        domain={drawerDomain}
        onClose={() => setDrawerDomain(null)}
        onCopyClaim={(d) => void handleCopyAndClaim(d)}
        onStatusChange={(id, st) => void handleStatusChange(id, st)}
        onPivot={onPivot}
        onRecheck={onRecheck}
        onQueueOutbound={(url, parent) => void handleQueueOutbound(url, parent)}
      />
    </div>
  );
}
