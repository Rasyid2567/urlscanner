import { useState, type ReactNode } from 'react';
import {
  Archive,
  Crosshair,
  Globe,
  ListChecks,
  Menu,
  Moon,
  Settings,
  Square,
  Sun,
  X,
} from 'lucide-react';
import { useI18n } from '../hooks/useI18n';
import type { ThemeMode } from '../hooks/useTheme';
import { LANGUAGES, type LangCode } from '../i18n';
import type { JobItem, QueueCounts } from '../types';
import { BrandLogo } from './BrandLogo';

export type NavTab = 'queue' | 'intake' | 'archive' | 'settings';

interface ShellProps {
  activeTab: NavTab;
  onTabChange: (tab: NavTab) => void;
  counts: QueueCounts | null;
  activeJob: JobItem | null;
  onCancelJob?: (jobId: string) => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  children: ReactNode;
}

export function Shell({
  activeTab,
  onTabChange,
  counts,
  activeJob,
  onCancelJob,
  theme,
  onToggleTheme,
  children,
}: ShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const { lang, setLang, t } = useI18n();

  const archiveCount = counts
    ? counts.manual_count + counts.blocked_count + counts.parked_count + counts.dead_count
    : 0;

  const workspaceItems: Array<{
    id: NavTab;
    label: string;
    subtitle: string;
    icon: typeof ListChecks;
    badge?: number;
  }> = [
    {
      id: 'queue',
      label: t('navQueue'),
      subtitle: t('queueSubtitle'),
      icon: ListChecks,
      badge: counts?.new_count,
    },
    {
      id: 'intake',
      label: t('navIntake'),
      subtitle: t('intakeSubtitle'),
      icon: Crosshair,
      badge: counts?.pending_count || undefined,
    },
    {
      id: 'archive',
      label: t('navArchive'),
      subtitle: t('archiveSubtitle'),
      icon: Archive,
      badge: archiveCount || undefined,
    },
  ];

  const systemItems: Array<{
    id: NavTab;
    label: string;
    subtitle: string;
    icon: typeof Settings;
    badge?: number;
  }> = [
    {
      id: 'settings',
      label: t('navSettings'),
      subtitle: t('settingsSubtitle'),
      icon: Settings,
    },
  ];

  const activeItem = [...workspaceItems, ...systemItems].find((n) => n.id === activeTab)!;

  const handleSelect = (id: NavTab) => {
    onTabChange(id);
    setMobileOpen(false);
  };

  const renderNavButton = (item: (typeof workspaceItems)[number]) => {
    const Icon = item.icon;
    const isActive = activeTab === item.id;
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => handleSelect(item.id)}
        className={`flex h-9 w-full items-center justify-between rounded-[10px] px-3 text-[13px] transition-all ${
          isActive
            ? 'bg-[var(--active)] font-medium text-[var(--accent-ink)]'
            : 'font-medium text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]'
        }`}
      >
        <span className="flex items-center gap-2.5">
          <Icon size={17} strokeWidth={1.8} />
          <span>{item.label}</span>
        </span>
        {item.badge !== undefined && item.badge > 0 && (
          <span
            className={`num rounded-md px-1.5 py-0.5 text-[11px] font-medium ${
              isActive
                ? 'bg-[var(--primary)] text-white'
                : 'bg-[var(--surface-2)] text-[var(--muted)]'
            }`}
          >
            {item.badge}
          </span>
        )}
      </button>
    );
  };

  const sidebarContent = (
    <aside className="bg-vibrancy flex h-full w-64 flex-col justify-between border-r border-[var(--rule)] lg:w-[264px]">
      <div>
        {/* Brand Header */}
        <div className="flex items-center justify-between border-b border-[var(--rule)] px-5 py-4">
          <div className="flex items-center gap-3">
            <BrandLogo size={34} />
            <div className="flex flex-col">
              <span className="text-[16px] font-semibold leading-tight tracking-tight text-[var(--text)]">
                URLScanner
              </span>
              <span className="mono mt-0.5 text-[11px] text-[var(--muted)]">
                v{__APP_VERSION__}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            className="rounded-lg p-1.5 text-[var(--muted)] hover:bg-[var(--surface-2)] lg:hidden"
            aria-label={t('closeMenu')}
          >
            <X size={18} />
          </button>
        </div>

        {/* Navigation Groups */}
        <nav className="mt-3 space-y-0.5 px-3" aria-label="Main navigation">
          {workspaceItems.map(renderNavButton)}

          <div className="pt-4">
            <p className="mb-1.5 px-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--faint)]">
              System
            </p>
            {systemItems.map(renderNavButton)}
          </div>
        </nav>
      </div>

      {/* Footer Status */}
      {activeJob && (
        <div className="border-t border-[var(--rule)] p-4">
          <div className="panel-section p-3">
            <div className="flex items-center justify-between gap-2 text-[12px]">
              <span className="max-w-[115px] truncate font-medium text-[var(--text)]">
                {activeJob.job_type}: {activeJob.target}
              </span>
              <div className="flex items-center gap-1.5">
                <span className="num text-[11px] font-semibold text-[var(--brand-500)]">
                  {activeJob.processed_items}/{activeJob.total_items || '?'}
                </span>
                {onCancelJob && (
                  <button
                    type="button"
                    onClick={() => onCancelJob(activeJob.id)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--negative)] hover:bg-[var(--negative)]/10"
                    title={t('btnStopJob')}
                  >
                    <Square size={9} fill="currentColor" />
                    {t('btnStopJob')}
                  </button>
                )}
              </div>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]">
              <div
                className="h-full rounded-full bg-[var(--brand-500)] transition-all duration-200"
                style={{
                  width:
                    activeJob.total_items > 0
                      ? `${Math.min(100, Math.round((activeJob.processed_items / activeJob.total_items) * 100))}%`
                      : '35%',
                }}
              />
            </div>
          </div>
        </div>
      )}
    </aside>
  );

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[var(--ground)] text-[var(--text)]">
      {/* Mobile Sidebar Overlay */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="fixed inset-0 bg-black/25" onClick={() => setMobileOpen(false)} />
          <div className="relative z-50 h-full">{sidebarContent}</div>
        </div>
      )}

      {/* Desktop Sidebar */}
      <div className="hidden h-full shrink-0 lg:flex">{sidebarContent}</div>

      {/* Main Column */}
      <div className="relative isolate flex h-full min-w-0 flex-1 flex-col">
        {/* 9Router Unified Header */}
        <header className="z-20 shrink-0 border-b border-[var(--rule)] bg-[var(--surface)]/70 px-4 py-3 backdrop-blur-xl lg:bg-transparent lg:px-8 lg:pt-5 lg:pb-4 lg:backdrop-blur-none">
          <div className="mx-auto flex w-full max-w-[1360px] items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                onClick={() => setMobileOpen(true)}
                className="btn-secondary h-9 w-9 shrink-0 px-0 lg:hidden"
                aria-label={t('openMenu')}
              >
                <Menu size={17} />
              </button>
              <div className="min-w-0">
                <h1 className="truncate text-[18px] font-semibold tracking-tight text-[var(--text)] lg:text-[22px]">
                  {activeItem.label}
                </h1>
                <p className="hidden truncate text-[12.5px] text-[var(--muted)] sm:block">
                  {activeItem.subtitle}
                </p>
              </div>
            </div>

            {/* Right Header Controls: Language + Theme Toggle */}
            <div className="flex shrink-0 items-center gap-2">
              <div className="relative flex items-center">
                <Globe
                  size={14}
                  className="pointer-events-none absolute left-2.5 text-[var(--muted)]"
                />
                <select
                  value={lang}
                  onChange={(e) => setLang(e.target.value as LangCode)}
                  aria-label={t('languageLabel')}
                  className="control-select h-9 max-w-[116px] pl-8 pr-6 text-[12.5px] sm:max-w-none sm:pr-7"
                >
                  {LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={onToggleTheme}
                className="btn-secondary h-9 px-3 text-[12.5px]"
                aria-label={t('toggleThemeLabel')}
              >
                {theme === 'light' ? <Moon size={15} /> : <Sun size={15} />}
                <span className="hidden sm:inline">
                  {theme === 'light' ? t('darkMode') : t('lightMode')}
                </span>
              </button>
            </div>
          </div>
        </header>

        {/* Scrollable Content */}
        <main className="flex-1 overflow-y-auto p-4 lg:p-8">
          <div className="mx-auto w-full max-w-[1360px]">{children}</div>
        </main>
      </div>
    </div>
  );
}
