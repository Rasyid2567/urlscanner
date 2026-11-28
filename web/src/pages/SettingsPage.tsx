import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ArrowRightLeft, CheckCircle2, Database, Plus, RefreshCw, Save, Trash2, XCircle } from 'lucide-react';
import { api } from '../api/client';
import type { ToastMessage } from '../components/Toast';
import { useI18n } from '../hooks/useI18n';
import type {
  BlacklistRow,
  ConnectionTestResult,
  DatabaseInfo,
  DatabaseProvider,
  KeywordRow,
  MigrationDirection,
  MigrationResult,
  SettingsMap,
} from '../types';

type SettingsTab = 'general' | 'database' | 'keywords' | 'blacklist' | 'trustpositif';

export function SettingsPage({
  notify,
}: {
  notify: (text: string, tone?: ToastMessage['tone']) => void;
}) {
  const { t } = useI18n();
  const [subTab, setSubTab] = useState<SettingsTab>('general');
  const [settings, setSettings] = useState<SettingsMap | null>(null);
  const [tpCount, setTpCount] = useState(0);
  const [keywords, setKeywords] = useState<KeywordRow[]>([]);
  const [blacklist, setBlacklist] = useState<BlacklistRow[]>([]);

  const [newKwTerm, setNewKwTerm] = useState('');
  const [newKwCat, setNewKwCat] = useState('slot');
  const [newKwWeight, setNewKwWeight] = useState(25);

  const [newBlDomain, setNewBlDomain] = useState('');
  const [newBlReason, setNewBlReason] = useState('custom');
  const [saving, setSaving] = useState(false);

  const [dbInfo, setDbInfo] = useState<DatabaseInfo | null>(null);
  const [dbProvider, setDbProvider] = useState<DatabaseProvider>('sqlite');
  const [supabaseUriInput, setSupabaseUriInput] = useState('');
  const [dbActiveJobs, setDbActiveJobs] = useState(false);
  const [dbTesting, setDbTesting] = useState(false);
  const [dbSwitching, setDbSwitching] = useState(false);
  const [dbTestResult, setDbTestResult] = useState<ConnectionTestResult | null>(null);
  const [migratingDir, setMigratingDir] = useState<MigrationDirection | null>(null);
  const [migrationResult, setMigrationResult] = useState<MigrationResult | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [sRes, kwRes, blRes, dbRes] = await Promise.all([
        api.getSettings(),
        api.listKeywords(),
        api.listBlacklist(),
        api.getDatabaseSettings(),
      ]);
      setSettings(sRes.settings);
      setTpCount(sRes.trustpositif_count);
      setKeywords(kwRes.keywords);
      setBlacklist(blRes.blacklist);
      setDbInfo(dbRes.database);
      setDbProvider(dbRes.database.provider);
      setDbActiveJobs(dbRes.active_jobs);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load settings', 'error');
    }
  }, [notify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveGeneral = async (e: FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    try {
      const res = await api.updateSettings(settings);
      setSettings(res.settings);
      notify(t('toastSettingsSaved'), 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to save settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleAddKeyword = async (e: FormEvent) => {
    e.preventDefault();
    if (!newKwTerm.trim()) return;
    try {
      const res = await api.addKeyword(newKwTerm, newKwCat, newKwWeight);
      setKeywords((prev) => [res.keyword, ...prev]);
      setNewKwTerm('');
      notify(`${res.keyword.term}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to add keyword', 'error');
    }
  };

  const handleToggleKeyword = async (kw: KeywordRow) => {
    try {
      const res = await api.updateKeyword(kw.id, { enabled: kw.enabled !== 1 });
      setKeywords((prev) => prev.map((k) => (k.id === kw.id ? res.keyword : k)));
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update keyword', 'error');
    }
  };

  const handleDeleteKeyword = async (id: number) => {
    try {
      await api.deleteKeyword(id);
      setKeywords((prev) => prev.filter((k) => k.id !== id));
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to delete keyword', 'error');
    }
  };

  const handleAddBlacklist = async (e: FormEvent) => {
    e.preventDefault();
    if (!newBlDomain.trim()) return;
    try {
      const res = await api.addBlacklist(newBlDomain, newBlReason);
      setBlacklist((prev) => [...prev, res.item].sort((a, b) => a.domain.localeCompare(b.domain)));
      setNewBlDomain('');
      notify(`${res.item.domain}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to add blacklist', 'error');
    }
  };

  const handleDeleteBlacklist = async (id: number) => {
    try {
      await api.deleteBlacklist(id);
      setBlacklist((prev) => prev.filter((b) => b.id !== id));
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to delete blacklist', 'error');
    }
  };

  const handleSyncTrustPositif = async () => {
    if (!settings) return;
    try {
      await api.syncTrustPositif(settings.trustpositif_source_url);
      notify(t('toastTpSyncStarted'), 'success');
      setTimeout(() => void loadAll(), 2500);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Sync failed', 'error');
    }
  };

  const handleTestDb = async () => {
    setDbTesting(true);
    setDbTestResult(null);
    try {
      const res = await api.testDatabaseConnection({
        provider: dbProvider,
        supabase_url: supabaseUriInput.trim() || undefined,
      });
      setDbTestResult(res);
    } catch (err) {
      setDbTestResult({
        ok: false,
        provider: dbProvider,
        latency_ms: 0,
        error: err instanceof Error ? err.message : 'Test failed',
      });
    } finally {
      setDbTesting(false);
    }
  };

  const handleSaveSwitchDb = async (e: FormEvent) => {
    e.preventDefault();
    setDbSwitching(true);
    try {
      const res = await api.updateDatabaseSettings({
        provider: dbProvider,
        supabase_url: supabaseUriInput.trim() || undefined,
      });
      setDbInfo(res.database);
      setSupabaseUriInput('');
      setDbTestResult(null);
      notify(
        `${t('toastDbSwitched')} ${res.database.provider === 'supabase' ? 'Supabase' : 'SQLite'}`,
        'success'
      );
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to switch database', 'error');
    } finally {
      setDbSwitching(false);
    }
  };

  const handleMigrateDb = async (direction: MigrationDirection) => {
    setMigratingDir(direction);
    try {
      const res = await api.migrateDatabase({
        direction,
        supabase_url: supabaseUriInput.trim() || undefined,
      });
      setMigrationResult(res.result);
      notify(t('toastMigrationDone'), 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Migration failed', 'error');
    } finally {
      setMigratingDir(null);
    }
  };

  const tabs: Array<{ id: SettingsTab; label: string }> = [
    { id: 'general', label: t('setTabGeneral') },
    { id: 'database', label: t('setTabDatabase') },
    { id: 'keywords', label: `${t('setTabKeywords')} (${keywords.length})` },
    { id: 'blacklist', label: `${t('setTabBlacklist')} (${blacklist.length})` },
    { id: 'trustpositif', label: t('setTabTrustPositif') },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-1 border-b border-[var(--border)]">
        {tabs.map((tab) => {
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`relative px-3 py-2 text-[13px] transition-colors ${
                active ? 'font-medium text-[var(--text)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              {tab.label}
              {active && <span className="absolute bottom-0 left-0 right-0 h-[2px] rounded-full bg-[var(--brand-500)]" />}
            </button>
          );
        })}
      </div>

      {subTab === 'general' && settings && (
        <form onSubmit={(e) => void handleSaveGeneral(e)} className="panel max-w-2xl space-y-4 p-6">
          <div>
            <label className="mb-1.5 block text-[13px] font-medium">{t('setCopyFormat')}</label>
            <select
              value={settings.copy_format}
              onChange={(e) =>
                setSettings({ ...settings, copy_format: e.target.value as 'https' | 'bare' })
              }
              className="control-select w-full"
            >
              <option value="https">{t('setCopyHttps')}</option>
              <option value="bare">{t('setCopyBare')}</option>
            </select>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-[13px] font-medium">{t('setConcurrency')}</label>
              <input
                type="number"
                min={1}
                max={60}
                value={settings.concurrency}
                onChange={(e) =>
                  setSettings({ ...settings, concurrency: Number(e.target.value) || 20 })
                }
                className="control-input mono num w-full"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[13px] font-medium">{t('setTimeout')}</label>
              <input
                type="number"
                min={2000}
                max={30000}
                step={500}
                value={settings.timeout_ms}
                onChange={(e) =>
                  setSettings({ ...settings, timeout_ms: Number(e.target.value) || 10000 })
                }
                className="control-input mono num w-full"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-[13px] font-medium">{t('setUrlscanKey')}</label>
            <input
              type="password"
              value={settings.urlscan_api_key}
              onChange={(e) => setSettings({ ...settings, urlscan_api_key: e.target.value })}
              placeholder={t('setUrlscanPlaceholder')}
              className="control-input mono w-full"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-[13px] font-medium">{t('setLocalMarker')}</label>
            <input
              type="text"
              value={settings.claimer_name}
              onChange={(e) => setSettings({ ...settings, claimer_name: e.target.value })}
              className="control-input w-full"
            />
          </div>

          <div className="space-y-3 border-t border-[var(--rule)] pt-4">
            <div className="text-[13.5px] font-semibold text-[var(--text)]">
              {t('setDeepPivotTitle')}
            </div>
            <label className="flex cursor-pointer items-center justify-between rounded-md border border-[var(--border)] bg-[var(--ground)] px-3 py-2.5 text-[13px]">
              <span>{t('setDeepPivotDefault')}</span>
              <input
                type="checkbox"
                checked={settings.auto_pivot_default}
                onChange={(e) =>
                  setSettings({ ...settings, auto_pivot_default: e.target.checked })
                }
                className="h-4 w-4 accent-[var(--accent)]"
              />
            </label>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium">
                  {t('setDeepPivotMaxDepth')}
                </label>
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={settings.auto_pivot_max_depth}
                  onChange={(e) => {
                    const n = Number.parseInt(e.target.value, 10);
                    setSettings({
                      ...settings,
                      auto_pivot_max_depth: Number.isNaN(n) ? 0 : Math.min(Math.max(n, 0), 20),
                    });
                  }}
                  className="control-input mono num w-full"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium">
                  {t('setDeepPivotMaxDomains')}
                </label>
                <input
                  type="number"
                  min={10}
                  max={5000}
                  step={10}
                  value={settings.auto_pivot_max_domains}
                  onChange={(e) => {
                    const n = Number.parseInt(e.target.value, 10);
                    setSettings({
                      ...settings,
                      auto_pivot_max_domains: Number.isNaN(n) ? 10 : Math.min(Math.max(n, 10), 5000),
                    });
                  }}
                  className="control-input mono num w-full"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium">
                  {t('setDeepPivotMinScore')}
                </label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={settings.auto_pivot_min_score}
                  onChange={(e) => {
                    const n = Number.parseInt(e.target.value, 10);
                    setSettings({
                      ...settings,
                      auto_pivot_min_score: Number.isNaN(n) ? 0 : Math.min(Math.max(n, 0), 100),
                    });
                  }}
                  className="control-input mono num w-full"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium">
                  {t('setDeepPivotDelay')}
                </label>
                <input
                  type="number"
                  min={200}
                  max={5000}
                  step={100}
                  value={settings.auto_pivot_osint_delay_ms}
                  onChange={(e) => {
                    const n = Number.parseInt(e.target.value, 10);
                    setSettings({
                      ...settings,
                      auto_pivot_osint_delay_ms: Number.isNaN(n)
                        ? 800
                        : Math.min(Math.max(n, 200), 5000),
                    });
                  }}
                  className="control-input mono num w-full"
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end border-t border-[var(--rule)] pt-4">
            <button type="submit" disabled={saving} className="btn-primary">
              <Save size={14} />
              {saving ? t('btnSaving') : t('btnSaveSettings')}
            </button>
          </div>
        </form>
      )}

      {subTab === 'keywords' && (
        <div className="space-y-4">
          <form onSubmit={(e) => void handleAddKeyword(e)} className="panel flex flex-wrap items-end gap-3 p-4">
            <div className="min-w-[200px] flex-1">
              <label className="mb-1 block text-[12px] font-medium">{t('kwNewLabel')}</label>
              <input
                type="text"
                value={newKwTerm}
                onChange={(e) => setNewKwTerm(e.target.value)}
                placeholder={t('kwNewPlaceholder')}
                className="control-input w-full"
              />
            </div>
            <div>
              <label className="mb-1 block text-[12px] font-medium">{t('kwCatLabel')}</label>
              <select
                value={newKwCat}
                onChange={(e) => setNewKwCat(e.target.value)}
                className="control-select"
              >
                <option value="slot">slot</option>
                <option value="togel">togel</option>
                <option value="casino">casino</option>
                <option value="bola">bola</option>
                <option value="amp">amp</option>
                <option value="generic">generic</option>
              </select>
            </div>
            <div className="w-24">
              <label className="mb-1 block text-[12px] font-medium">{t('kwWeightLabel')}</label>
              <input
                type="number"
                min={1}
                max={100}
                value={newKwWeight}
                onChange={(e) => setNewKwWeight(Number(e.target.value) || 15)}
                className="control-input mono num w-full"
              />
            </div>
            <button type="submit" className="btn-primary">
              <Plus size={14} />
              {t('btnAdd')}
            </button>
          </form>

          <div className="panel overflow-hidden">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--border)] text-[12px] font-medium text-[var(--muted)]">
                  <th className="px-4 py-2.5 font-medium">{t('colTerm')}</th>
                  <th className="px-3 py-2.5 font-medium">{t('colCategory')}</th>
                  <th className="px-3 py-2.5 text-right font-medium">{t('colWeight')}</th>
                  <th className="px-3 py-2.5 font-medium">{t('colEnabled')}</th>
                  <th className="px-4 py-2.5 text-right font-medium">{t('colDelete')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--rule)]">
                {keywords.map((kw) => (
                  <tr key={kw.id} className="hover:bg-[var(--raised)]">
                    <td className="px-4 py-2.5 font-medium text-[var(--text)]">{kw.term}</td>
                    <td className="px-3 py-2.5 text-[12px] text-[var(--muted)]">{kw.category}</td>
                    <td className="mono num px-3 py-2.5 text-right text-[13px]">{kw.weight}</td>
                    <td className="px-3 py-2.5">
                      <input
                        type="checkbox"
                        checked={kw.enabled === 1}
                        onChange={() => void handleToggleKeyword(kw)}
                        className="accent-[var(--accent)]"
                      />
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => void handleDeleteKeyword(kw.id)}
                        className="rounded p-1 text-[var(--muted)] hover:text-[var(--negative)]"
                        aria-label={`${t('colDelete')} ${kw.term}`}
                      >
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'blacklist' && (
        <div className="space-y-4">
          <form onSubmit={(e) => void handleAddBlacklist(e)} className="panel flex flex-wrap items-end gap-3 p-4">
            <div className="min-w-[220px] flex-1">
              <label className="mb-1 block text-[12px] font-medium">{t('blNewLabel')}</label>
              <input
                type="text"
                value={newBlDomain}
                onChange={(e) => setNewBlDomain(e.target.value)}
                placeholder={t('blNewPlaceholder')}
                className="control-input mono w-full"
              />
            </div>
            <div className="w-36">
              <label className="mb-1 block text-[12px] font-medium">{t('blReasonLabel')}</label>
              <input
                type="text"
                value={newBlReason}
                onChange={(e) => setNewBlReason(e.target.value)}
                className="control-input w-full"
              />
            </div>
            <button type="submit" className="btn-primary">
              <Plus size={14} />
              {t('btnAdd')}
            </button>
          </form>

          <div className="panel overflow-hidden">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--border)] text-[12px] font-medium text-[var(--muted)]">
                  <th className="px-4 py-2.5 font-medium">{t('colDomain')}</th>
                  <th className="px-3 py-2.5 font-medium">{t('blReasonLabel')}</th>
                  <th className="px-4 py-2.5 text-right font-medium">{t('colDelete')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--rule)]">
                {blacklist.map((item) => (
                  <tr key={item.id} className="hover:bg-[var(--raised)]">
                    <td className="mono px-4 py-2.5 text-[13px] text-[var(--text)]">
                      {item.domain}
                    </td>
                    <td className="px-3 py-2.5 text-[12px] text-[var(--muted)]">{item.reason}</td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => void handleDeleteBlacklist(item.id)}
                        className="rounded p-1 text-[var(--muted)] hover:text-[var(--negative)]"
                        aria-label={`${t('colDelete')} ${item.domain}`}
                      >
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'trustpositif' && settings && (
        <div className="panel max-w-2xl space-y-5 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--rule)] pb-4">
            <div>
              <div className="text-[14px] font-semibold text-[var(--text)]">{t('tpTitle')}</div>
              <div className="mt-1 text-[12px] text-[var(--muted)]">
                {t('tpStored')}{' '}
                <span className="mono num font-semibold text-[var(--text)]">{tpCount}</span>{' '}
                {t('domainsNoun')}
                {settings.trustpositif_last_sync
                  ? ` · ${t('tpLastSync')} ${settings.trustpositif_last_sync.slice(0, 19).replace('T', ' ')}`
                  : ` · ${t('tpNeverSynced')}`}
              </div>
            </div>
            <button type="button" onClick={() => void handleSyncTrustPositif()} className="btn-primary">
              <RefreshCw size={14} />
              {t('btnSyncTp')}
            </button>
          </div>

          <form onSubmit={(e) => void handleSaveGeneral(e)} className="space-y-4">
            <div>
              <label className="mb-1.5 block text-[13px] font-medium">{t('tpSourceUrlLabel')}</label>
              <input
                type="url"
                value={settings.trustpositif_source_url}
                onChange={(e) =>
                  setSettings({ ...settings, trustpositif_source_url: e.target.value })
                }
                className="control-input mono w-full text-[12px]"
              />
            </div>

            <div className="flex items-center justify-between rounded-md border border-[var(--border)] bg-[var(--ground)] p-3">
              <div>
                <div className="text-[13px] font-medium text-[var(--text)]">{t('tpDnsTitle')}</div>
                <div className="text-[12px] text-[var(--muted)]">{t('tpDnsDesc')}</div>
              </div>
              <input
                type="checkbox"
                checked={settings.dns_check_enabled}
                onChange={(e) =>
                  setSettings({ ...settings, dns_check_enabled: e.target.checked })
                }
                className="h-4 w-4 accent-[var(--accent)]"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-[13px] font-medium">{t('tpDnsServerLabel')}</label>
              <input
                type="text"
                value={settings.dns_filter_server}
                onChange={(e) =>
                  setSettings({ ...settings, dns_filter_server: e.target.value })
                }
                placeholder="180.131.144.144"
                className="control-input mono w-full"
              />
            </div>

            <div className="flex justify-end border-t border-[var(--rule)] pt-4">
              <button type="submit" disabled={saving} className="btn-primary">
                <Save size={14} />
                {t('btnSaveConfig')}
              </button>
            </div>
          </form>
        </div>
      )}

      {subTab === 'database' && (
        <div className="max-w-2xl space-y-5">
          <form onSubmit={(e) => void handleSaveSwitchDb(e)} className="panel space-y-4 p-6">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--rule)] pb-4">
              <div className="flex items-start gap-3">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-[10px] border border-[var(--rule)] bg-[var(--ground)] text-[var(--brand-500)]">
                  <Database size={17} />
                </div>
                <div>
                  <div className="text-[14.5px] font-semibold text-[var(--text)]">{t('dbTitle')}</div>
                  <div className="mt-0.5 text-[12px] text-[var(--muted)]">{t('dbSubtitle')}</div>
                </div>
              </div>
              {dbInfo && (
                <span className="rounded-md border border-[var(--brand-500)]/40 bg-[var(--active)] px-2.5 py-1 text-[12px] font-medium text-[var(--accent-ink)]">
                  {t('dbActiveLabel')}{' '}
                  {dbInfo.provider === 'supabase' ? 'Supabase' : 'SQLite'}
                </span>
              )}
            </div>

            {dbActiveJobs && (
              <div className="rounded-md border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-3 py-2 text-[12.5px] text-[var(--text)]">
                {t('dbActiveJobsWarning')}
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-[13px] font-medium">{t('dbProviderLabel')}</label>
              <select
                value={dbProvider}
                onChange={(e) => {
                  setDbProvider(e.target.value as DatabaseProvider);
                  setDbTestResult(null);
                }}
                className="control-select w-full"
              >
                <option value="sqlite">{t('dbSqliteOption')}</option>
                <option value="supabase">{t('dbSupabaseOption')}</option>
              </select>
            </div>

            {dbInfo && (
              <div className="rounded-md border border-[var(--border)] bg-[var(--ground)] px-3 py-2 text-[12px] text-[var(--muted)]">
                <span className="font-medium text-[var(--text)]">{t('dbSqlitePathLabel')}:</span>{' '}
                <span className="mono break-all">{dbInfo.sqlite_path}</span>
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-[13px] font-medium">
                {t('dbSupabaseUriLabel')}
              </label>
              <input
                type="password"
                value={supabaseUriInput}
                onChange={(e) => setSupabaseUriInput(e.target.value)}
                placeholder={
                  dbInfo?.has_supabase_url
                    ? dbInfo.supabase_url_masked
                    : t('dbSupabaseUriPlaceholder')
                }
                className="control-input mono w-full text-[12.5px]"
              />
              <p className="mt-1.5 text-[11.5px] text-[var(--muted)]">{t('dbSupabaseUriHint')}</p>
            </div>

            {dbTestResult && (
              <div
                className={`flex items-center gap-2 rounded-md border px-3 py-2 text-[12.5px] ${
                  dbTestResult.ok
                    ? 'border-[var(--positive)]/40 bg-[var(--positive)]/10 text-[var(--text)]'
                    : 'border-[var(--negative)]/40 bg-[var(--negative)]/10 text-[var(--negative)]'
                }`}
              >
                {dbTestResult.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                <span>
                  {dbTestResult.ok
                    ? `${t('dbTestOk')} (${dbTestResult.latency_ms}ms${
                        dbTestResult.domain_count !== undefined
                          ? ` · ${dbTestResult.domain_count} ${t('domainsNoun')}`
                          : ''
                      })`
                    : `${t('dbTestFail')} ${dbTestResult.error}`}
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--rule)] pt-4">
              <button
                type="button"
                onClick={() => void handleTestDb()}
                disabled={dbTesting || dbSwitching}
                className="btn-secondary"
              >
                <RefreshCw size={14} className={dbTesting ? 'animate-spin' : ''} />
                {dbTesting ? t('btnTesting') : t('btnTestConnection')}
              </button>
              <button
                type="submit"
                disabled={dbSwitching || dbTesting || dbActiveJobs}
                className="btn-primary"
              >
                <Save size={14} />
                {dbSwitching ? t('btnSwitchingDb') : t('btnSaveSwitchDb')}
              </button>
            </div>
          </form>

          <div className="panel space-y-4 p-6">
            <div>
              <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text)]">
                <ArrowRightLeft size={15} className="text-[var(--brand-500)]" />
                <span>{t('dbMigrateTitle')}</span>
              </div>
              <p className="mt-1 text-[12.5px] text-[var(--muted)]">{t('dbMigrateDesc')}</p>
            </div>

            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={() => void handleMigrateDb('sqlite_to_supabase')}
                disabled={migratingDir !== null || dbActiveJobs}
                className="btn-secondary"
              >
                <ArrowRightLeft size={14} />
                {migratingDir === 'sqlite_to_supabase'
                  ? t('btnMigrating')
                  : t('btnMigrateToSupabase')}
              </button>
              <button
                type="button"
                onClick={() => void handleMigrateDb('supabase_to_sqlite')}
                disabled={migratingDir !== null || dbActiveJobs}
                className="btn-secondary"
              >
                <ArrowRightLeft size={14} />
                {migratingDir === 'supabase_to_sqlite'
                  ? t('btnMigrating')
                  : t('btnMigrateToSqlite')}
              </button>
            </div>

            {migrationResult && (
              <div className="panel-section grid grid-cols-2 gap-3 p-3.5 text-[12px] sm:grid-cols-5">
                <div>
                  <div className="text-[11px] text-[var(--muted)]">Domains</div>
                  <div className="mono num font-semibold text-[var(--text)]">
                    +{migrationResult.domains.inserted} / {migrationResult.domains.skipped} skip
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--muted)]">Jobs</div>
                  <div className="mono num font-semibold text-[var(--text)]">
                    +{migrationResult.jobs.inserted} / {migrationResult.jobs.skipped} skip
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--muted)]">Keywords</div>
                  <div className="mono num font-semibold text-[var(--text)]">
                    +{migrationResult.keywords.inserted} / {migrationResult.keywords.skipped} skip
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--muted)]">Blacklist</div>
                  <div className="mono num font-semibold text-[var(--text)]">
                    +{migrationResult.blacklist.inserted} / {migrationResult.blacklist.skipped} skip
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--muted)]">TrustPositif</div>
                  <div className="mono num font-semibold text-[var(--text)]">
                    +{migrationResult.trustpositif.inserted} / {migrationResult.trustpositif.skipped} skip
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
