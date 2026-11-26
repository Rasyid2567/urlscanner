import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, Crosshair, ExternalLink, RefreshCw, Search } from 'lucide-react';
import { api } from '../api/client';
import { DomainDetailDrawer } from '../components/DomainDetailDrawer';
import { HealthStatusBadge } from '../components/StatusBadge';
import type { ToastMessage } from '../components/Toast';
import { useI18n } from '../hooks/useI18n';
import type { DomainItem, QueueCounts, TriageStatus } from '../types';

type ArchiveSubTab = 'cf_challenge' | 'blocked_any' | 'parked' | 'dead';

interface ArchivePageProps {
  counts: QueueCounts | null;
  onCountsUpdate: (counts: QueueCounts) => void;
  refreshTick: number;
  onPivot: (domain: DomainItem) => void;
  onRecheck: (domain: DomainItem) => void;
  notify: (text: string, tone?: ToastMessage['tone']) => void;
}

export function ArchivePage({
  counts,
  onCountsUpdate,
  refreshTick,
  onPivot,
  onRecheck,
  notify,
}: ArchivePageProps) {
  const { t } = useI18n();
  const [subTab, setSubTab] = useState<ArchiveSubTab>('cf_challenge');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<DomainItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [drawerDomain, setDrawerDomain] = useState<DomainItem | null>(null);

  const loadArchive = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listDomains({
        view: 'archive',
        health_status: subTab,
        search,
        sort: 'newest',
        limit: 200,
      });
      setItems(res.items);
      onCountsUpdate(res.counts);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load archive', 'error');
    } finally {
      setLoading(false);
    }
  }, [subTab, search, notify, onCountsUpdate]);

  useEffect(() => {
    void loadArchive();
  }, [loadArchive, refreshTick]);

  const handlePromote = async (domain: DomainItem) => {
    try {
      await api.updateDomain(domain.id, { health_status: 'alive' });
      notify(`${t('toastMovedQueue')} ${domain.normalized_domain}`, 'success');
      void loadArchive();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to promote domain', 'error');
    }
  };

  const handleCopyClaim = async (domain: DomainItem) => {
    try {
      const res = await api.claimDomain(domain.id);
      try {
        await navigator.clipboard.writeText(res.copy_text);
      } catch {
        // Ignore clipboard failure
      }
      notify(`${t('toastCopiedMarked')} ${res.copy_text}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : t('toastMarkFailed'), 'error');
    }
  };

  const handleStatusChange = async (id: number, st: TriageStatus) => {
    try {
      const res = await api.updateDomain(id, { triage_status: st });
      setDrawerDomain(res.domain);
      void loadArchive();
    } catch (err) {
      notify(err instanceof Error ? err.message : t('toastStatusFailed'), 'error');
    }
  };

  const tabs: Array<{ id: ArchiveSubTab; label: string; count?: number }> = [
    { id: 'cf_challenge', label: t('tabManualCf'), count: counts?.manual_count },
    { id: 'blocked_any', label: t('tabBlocked'), count: counts?.blocked_count },
    { id: 'parked', label: t('tabParked'), count: counts?.parked_count },
    { id: 'dead', label: t('tabDead'), count: counts?.dead_count },
  ];

  return (
    <div className="space-y-5">
      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)]">
        <div className="flex flex-wrap gap-1">
          {tabs.map((tab) => {
            const active = subTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className={`relative px-3 py-2 text-[13px] transition-colors ${
                  active
                    ? 'font-medium text-[var(--text)]'
                    : 'text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                <span>{tab.label}</span>
                {tab.count !== undefined && (
                  <span className="num mono ml-1.5 text-[11px] text-[var(--muted)]">
                    ({tab.count})
                  </span>
                )}
                {active && (
                  <span className="absolute bottom-0 left-0 right-0 h-[2px] rounded-full bg-[var(--brand-500)]" />
                )}
              </button>
            );
          })}
        </div>

        <div className="relative mb-2 w-full sm:w-64">
          <Search
            size={14}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--faint)]"
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('searchArchivePlaceholder')}
            className="control-input h-8 w-full pl-8 text-[12px]"
          />
        </div>
      </div>

      <div className="panel overflow-hidden">
        {loading ? (
          <div className="px-4 py-8 text-center text-[13px] text-[var(--muted)]">
            {t('loadingText')}
          </div>
        ) : items.length === 0 ? (
          <div className="px-4 py-10 text-center text-[13px] text-[var(--muted)]">
            {t('archiveEmpty')}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--border)] text-[12px] font-medium text-[var(--muted)]">
                  <th className="px-4 py-2.5 font-medium">{t('colDomain')}</th>
                  <th className="px-3 py-2.5 font-medium">{t('colStatus')}</th>
                  <th className="px-3 py-2.5 font-medium">{t('colReasonNotes')}</th>
                  <th className="px-4 py-2.5 text-right font-medium">{t('colActions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--rule)]">
                {items.map((item) => (
                  <tr key={item.id} className="hover:bg-[var(--raised)]">
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => setDrawerDomain(item)}
                        className="text-[13.5px] font-medium tracking-[-0.01em] text-[var(--text)] hover:underline"
                      >
                        {item.normalized_domain}
                      </button>
                      <div className="mt-0.5 text-[11.5px] text-[var(--muted)]">
                        HTTP {item.http_status ?? '—'} · {item.ip_address || '—'}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <HealthStatusBadge status={item.health_status} />
                    </td>
                    <td className="max-w-[340px] px-3 py-3 text-[12px] text-[var(--muted)]">
                      {item.detection_notes || item.page_title || '—'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {item.health_status === 'cf_challenge' && (
                          <button
                            type="button"
                            onClick={() => void handlePromote(item)}
                            className="btn-secondary h-7 px-2 text-[11px]"
                            title={t('titleMoveQueue')}
                          >
                            <ArrowUpRight size={12} />
                            {t('btnMoveQueue')}
                          </button>
                        )}
                        <a
                          href={item.final_url || `https://${item.normalized_domain}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn-ghost w-7 px-0"
                          title={t('drawerOpenTab')}
                        >
                          <ExternalLink size={13} />
                        </a>
                        <button
                          type="button"
                          onClick={() => onRecheck(item)}
                          className="btn-ghost w-7 px-0"
                          title={t('drawerRecheck')}
                        >
                          <RefreshCw size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onPivot(item)}
                          className="btn-ghost w-7 px-0"
                          title={t('drawerPivot')}
                        >
                          <Crosshair size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <DomainDetailDrawer
        domain={drawerDomain}
        onClose={() => setDrawerDomain(null)}
        onCopyClaim={(d) => void handleCopyClaim(d)}
        onStatusChange={(id, st) => void handleStatusChange(id, st)}
        onPivot={onPivot}
        onRecheck={onRecheck}
        onQueueOutbound={async (url, parent) => {
          await api.ingestBulkText(url, parent);
          notify(t('toastLinkQueued'));
        }}
      />
    </div>
  );
}
