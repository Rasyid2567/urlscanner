import { Crosshair, ExternalLink, Plus, RefreshCw, X } from 'lucide-react';
import { useI18n } from '../hooks/useI18n';
import type { DomainItem, TriageStatus } from '../types';
import { ScoreBadge } from './ScoreBadge';
import { HealthStatusBadge, TriageStatusBadge } from './StatusBadge';

interface DomainDetailDrawerProps {
  domain: DomainItem | null;
  onClose: () => void;
  onCopyClaim: (domain: DomainItem) => void;
  onStatusChange: (id: number, status: TriageStatus) => void;
  onPivot: (domain: DomainItem) => void;
  onRecheck: (domain: DomainItem) => void;
  onQueueOutbound: (url: string, parentDomain: string) => void;
}

export function DomainDetailDrawer({
  domain,
  onClose,
  onCopyClaim,
  onStatusChange,
  onPivot,
  onRecheck,
  onQueueOutbound,
}: DomainDetailDrawerProps) {
  const { t } = useI18n();
  if (!domain) return null;

  const targetHref = domain.final_url || `https://${domain.normalized_domain}`;

  const statusLabel = (st: TriageStatus): string => {
    const map: Record<TriageStatus, string> = {
      new: t('statusNew'),
      claimed: t('statusClaimed'),
      submitted: t('statusSubmitted'),
      valid: t('statusValid'),
      duplicate: t('statusDuplicate'),
      rejected: t('statusRejected'),
    };
    return map[st];
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div className="fixed inset-0 bg-black/30" onClick={onClose} />
      <aside className="floating-surface relative z-50 flex h-full w-full max-w-[520px] flex-col border-l border-[var(--border)] bg-[var(--surface)]">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-[var(--border)] px-5 py-4">
          <div className="min-w-0 pr-3">
            <div className="truncate text-[17px] font-semibold tracking-[-0.02em] text-[var(--text)]">
              {domain.normalized_domain}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <HealthStatusBadge status={domain.health_status} />
              <TriageStatusBadge status={domain.triage_status} />
              <ScoreBadge score={domain.confidence_score} />
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1.5 text-[var(--muted)] hover:bg-[var(--raised)]"
            aria-label={t('drawerClose')}
          >
            <X size={18} />
          </button>
        </div>

        {/* Action Bar */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--ground)] px-5 py-3">
          <button
            type="button"
            onClick={() => onCopyClaim(domain)}
            className="btn-primary h-8 px-3 text-[12px]"
          >
            {t('btnCopyMark')}
          </button>
          <a
            href={targetHref}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-secondary h-8 px-2.5 text-[12px]"
          >
            <ExternalLink size={13} />
            {t('drawerOpenTab')}
          </a>
          <button
            type="button"
            onClick={() => onPivot(domain)}
            className="btn-secondary h-8 px-2.5 text-[12px]"
          >
            <Crosshair size={13} />
            {t('drawerPivot')}
          </button>
          <button
            type="button"
            onClick={() => onRecheck(domain)}
            className="btn-secondary h-8 px-2.5 text-[12px]"
          >
            <RefreshCw size={13} />
            {t('drawerRecheck')}
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4 text-[13px]">
          <section className="space-y-2">
            <div className="text-[12px] font-medium text-[var(--muted)]">{t('drawerSummary')}</div>
            <div className="panel-section space-y-2 p-3.5">
              <div>
                <div className="text-[11px] text-[var(--muted)]">{t('drawerTitle')}</div>
                <div className="font-medium text-[var(--text)]">{domain.page_title || '—'}</div>
              </div>
              {domain.meta_description && (
                <div>
                  <div className="text-[11px] text-[var(--muted)]">{t('drawerMetaDesc')}</div>
                  <div className="text-[var(--muted)]">{domain.meta_description}</div>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3 border-t border-[var(--rule)] pt-1">
                <div>
                  <div className="text-[11px] text-[var(--muted)]">{t('drawerHttpIp')}</div>
                  <div className="mono num text-[12px]">
                    {domain.http_status ?? '—'} · {domain.ip_address || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--muted)]">{t('drawerSource')}</div>
                  <div className="mono truncate text-[12px]">
                    {domain.source_type}
                    {domain.source_seed ? ` (${domain.source_seed})` : ''}
                  </div>
                  {(domain.pivot_depth > 0 || domain.parent_domain) && (
                    <div className="mono mt-0.5 truncate text-[11px] text-[var(--muted)]">
                      {t('drawerHop')} {domain.pivot_depth}
                      {domain.parent_domain ? ` · ${t('drawerParent')}: ${domain.parent_domain}` : ''}
                    </div>
                  )}
                </div>
              </div>
              {domain.detection_notes && (
                <div className="border-t border-[var(--rule)] pt-1 text-[12px] text-[var(--muted)]">
                  {domain.detection_notes}
                </div>
              )}
            </div>
          </section>

          <section className="space-y-2">
            <div className="text-[12px] font-medium text-[var(--muted)]">
              {t('drawerChangeStatus')}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(['new', 'claimed', 'submitted', 'valid', 'duplicate', 'rejected'] as TriageStatus[]).map(
                (st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => onStatusChange(domain.id, st)}
                    className={`h-7 rounded border px-2.5 text-[12px] transition-colors ${
                      domain.triage_status === st
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent-ink)]'
                        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    {statusLabel(st)}
                  </button>
                )
              )}
            </div>
          </section>

          <section className="space-y-2">
            <div className="text-[12px] font-medium text-[var(--muted)]">
              {t('drawerMatchedKw')} ({domain.matched_keywords.length})
            </div>
            {domain.matched_keywords.length === 0 ? (
              <div className="rounded-md border border-dashed border-[var(--border)] p-3 text-[12px] text-[var(--muted)]">
                {t('drawerNoKw')}
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {domain.matched_keywords.map((kw, i) => (
                  <span
                    key={`${kw.keyword}-${i}`}
                    className="inline-flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--ground)] px-2 py-1 text-[12px]"
                  >
                    <span className="font-medium text-[var(--text)]">{kw.keyword}</span>
                    <span className="mono num text-[11px] text-[var(--muted)]">
                      +{kw.weight} ({kw.location})
                    </span>
                  </span>
                ))}
              </div>
            )}
          </section>

          <section className="space-y-2">
            <div className="text-[12px] font-medium text-[var(--muted)]">
              {t('drawerRedirects')} ({domain.redirect_chain.length})
            </div>
            <div className="panel-section space-y-1.5 p-3.5">
              <div className="mono break-all text-[11px] text-[var(--muted)]">
                Original: {domain.original_url}
              </div>
              {domain.redirect_chain.map((hop, idx) => (
                <div
                  key={`${hop.url}-${idx}`}
                  className="mono flex items-start gap-2 text-[11px] text-[var(--text)]"
                >
                  <span className="num shrink-0 rounded bg-[var(--raised)] px-1.5 py-0.5 text-[10px]">
                    {hop.status_code}
                  </span>
                  <span className="break-all">{hop.url}</span>
                </div>
              ))}
            </div>
          </section>

          <section className="space-y-2">
            <div className="text-[12px] font-medium text-[var(--muted)]">
              {t('drawerOutbound')} ({domain.outbound_links.length})
            </div>
            {domain.outbound_links.length === 0 ? (
              <div className="rounded-md border border-dashed border-[var(--border)] p-3 text-[12px] text-[var(--muted)]">
                {t('drawerNoOutbound')}
              </div>
            ) : (
              <div className="divide-y divide-[var(--rule)] rounded-md border border-[var(--border)]">
                {domain.outbound_links.slice(0, 25).map((link) => (
                  <div
                    key={link.normalized_domain}
                    className="flex items-center justify-between gap-2 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium text-[var(--text)]">
                        {link.normalized_domain}
                      </div>
                      <div className="truncate text-[11px] text-[var(--muted)]">
                        {link.label}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onQueueOutbound(link.url, domain.normalized_domain)}
                      className="btn-secondary h-7 shrink-0 px-2 text-[11px]"
                    >
                      <Plus size={12} />
                      {t('drawerQueueBtn')}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}
