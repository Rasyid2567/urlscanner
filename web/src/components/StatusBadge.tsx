import { useI18n } from '../hooks/useI18n';
import type { TranslationKey } from '../i18n';
import type { HealthStatus, TriageStatus } from '../types';

const TRIAGE_KEYS: Record<TriageStatus, TranslationKey> = {
  new: 'statusNew',
  claimed: 'statusClaimed',
  submitted: 'statusSubmitted',
  valid: 'statusValid',
  duplicate: 'statusDuplicate',
  rejected: 'statusRejected',
};

const HEALTH_KEYS: Record<HealthStatus, TranslationKey> = {
  pending: 'healthPending',
  checking: 'healthChecking',
  alive: 'healthAlive',
  cf_challenge: 'healthCfChallenge',
  dead: 'healthDead',
  parked: 'healthParked',
  blocked_isp: 'healthBlockedIsp',
  blocked_trustpositif: 'healthBlockedTp',
};

export function TriageStatusBadge({ status }: { status: TriageStatus }) {
  const { t } = useI18n();
  let bg = 'var(--pill-info-bg)';
  let ink = 'var(--pill-info-ink)';

  if (status === 'valid') {
    bg = 'var(--pill-positive-bg)';
    ink = 'var(--pill-positive-ink)';
  } else if (status === 'claimed' || status === 'submitted') {
    bg = 'var(--accent-soft)';
    ink = 'var(--accent-ink)';
  } else if (status === 'duplicate') {
    bg = 'var(--pill-warning-bg)';
    ink = 'var(--pill-warning-ink)';
  } else if (status === 'rejected') {
    bg = 'var(--pill-negative-bg)';
    ink = 'var(--pill-negative-ink)';
  }

  return (
    <span
      className="inline-flex h-5 items-center rounded-md px-2 text-[11px] font-medium"
      style={{ backgroundColor: bg, color: ink }}
    >
      {t(TRIAGE_KEYS[status])}
    </span>
  );
}

export function HealthStatusBadge({ status }: { status: HealthStatus }) {
  const { t } = useI18n();
  let bg = 'var(--pill-info-bg)';
  let ink = 'var(--pill-info-ink)';

  if (status === 'alive') {
    bg = 'var(--pill-positive-bg)';
    ink = 'var(--pill-positive-ink)';
  } else if (status === 'cf_challenge') {
    bg = 'var(--pill-warning-bg)';
    ink = 'var(--pill-warning-ink)';
  } else if (status === 'blocked_isp' || status === 'blocked_trustpositif') {
    bg = 'var(--pill-negative-bg)';
    ink = 'var(--pill-negative-ink)';
  }

  return (
    <span
      className="inline-flex h-5 items-center rounded-md px-2 text-[11px] font-medium"
      style={{ backgroundColor: bg, color: ink }}
    >
      {t(HEALTH_KEYS[status])}
    </span>
  );
}
