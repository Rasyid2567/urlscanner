import { useCallback, useRef, useState } from 'react';
import { api } from './api/client';
import { Shell, type NavTab } from './components/Shell';
import { ToastContainer, type ToastMessage } from './components/Toast';
import { useI18n } from './hooks/useI18n';
import { useJobsSSE } from './hooks/useJobsSSE';
import { useTheme } from './hooks/useTheme';
import { ArchivePage } from './pages/ArchivePage';
import { IntakePage } from './pages/IntakePage';
import { SettingsPage } from './pages/SettingsPage';
import { TriageQueuePage } from './pages/TriageQueuePage';
import type { DomainItem } from './types';

export function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('queue');
  const [theme, toggleTheme] = useTheme();
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);
  const toastIdRef = useRef(1);
  const { t } = useI18n();

  const notify = useCallback((text: string, tone: ToastMessage['tone'] = 'neutral') => {
    const id = toastIdRef.current++;
    setToasts((prev) => [...prev, { id, text, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 2800);
  }, []);

  const handleDomainUpdate = useCallback((_domain: DomainItem) => {
    setRefreshTick((tick) => tick + 1);
  }, []);

  const { jobs, counts, setCounts } = useJobsSSE(handleDomainUpdate);
  const activeJob = jobs.find((j) => j.status === 'running') ?? null;

  const handlePivotDomain = async (domain: DomainItem) => {
    try {
      await api.startPivot({ domain_id: domain.id, sources: ['crtsh', 'urlscan', 'html'] });
      notify(`${t('toastPivotStarted')} ${domain.normalized_domain}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : t('toastPivotFailed'), 'error');
    }
  };

  const handleRecheckDomain = async (domain: DomainItem) => {
    try {
      await api.recheckDomain(domain.id);
      notify(`${t('toastRecheckStarted')} ${domain.normalized_domain}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : t('toastRecheckFailed'), 'error');
    }
  };

  const handleCancelJob = async (jobId: string) => {
    try {
      const res = await api.cancelJob(jobId);
      notify(`${t('toastJobStopped')} ${res.job.target || res.job.id}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : t('toastJobStopFailed'), 'error');
    }
  };

  return (
    <Shell
      activeTab={activeTab}
      onTabChange={setActiveTab}
      counts={counts}
      activeJob={activeJob}
      onCancelJob={handleCancelJob}
      theme={theme}
      onToggleTheme={toggleTheme}
    >
      {activeTab === 'queue' && (
        <TriageQueuePage
          counts={counts}
          onCountsUpdate={setCounts}
          refreshTick={refreshTick}
          onGoIntake={() => setActiveTab('intake')}
          onGoArchiveManual={() => setActiveTab('archive')}
          onPivot={handlePivotDomain}
          onRecheck={handleRecheckDomain}
          notify={notify}
        />
      )}

      {activeTab === 'intake' && (
        <IntakePage
          jobs={jobs}
          onJobStarted={() => setRefreshTick((tick) => tick + 1)}
          onCancelJob={(jobId) => void handleCancelJob(jobId)}
          notify={notify}
        />
      )}

      {activeTab === 'archive' && (
        <ArchivePage
          counts={counts}
          onCountsUpdate={setCounts}
          refreshTick={refreshTick}
          onPivot={handlePivotDomain}
          onRecheck={handleRecheckDomain}
          notify={notify}
        />
      )}

      {activeTab === 'settings' && <SettingsPage notify={notify} />}

      <ToastContainer toasts={toasts} />
    </Shell>
  );
}
