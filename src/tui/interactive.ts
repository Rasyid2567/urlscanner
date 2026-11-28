import { APP_VERSION } from '../config.js';
import type { AppContext } from '../server.js';
import { extractUrlsFromText, formatCopyUrl, normalizeCandidate } from '../services/normalizer.js';
import type { DomainItem, DomainView, TriageStatus } from '../types.js';
import { ANSI, padEnd, padStart } from './ansi.js';
import { openBrowser } from './browser.js';
import { copyToClipboard } from './clipboard.js';

export async function runInteractiveTui(
  url: string,
  ctx: AppContext
): Promise<'menu' | 'exit'> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return 'menu';
  }

  let view: DomainView = 'queue';
  let cursor = 0;
  let statusBanner = 'Ready. Use j/k navigate, c Copy & Mark, n New Pivot, i Quick Import.';
  let inputMode: null | 'pivot' | 'import' = null;
  let inputBuffer = '';

  const loadRows = async (): Promise<DomainItem[]> => {
    const res = await ctx.db.listDomains({
      view,
      sort: 'confidence_desc',
      limit: 50,
    });
    return res.items;
  };

  let rows = await loadRows();
  let rendering = false;

  const render = async () => {
    if (rendering) return;
    rendering = true;
    try {
      const cols = Math.max(process.stdout.columns || 100, 76);
      const counts = await ctx.db.getQueueCounts();
      if (rows.length > 0 && cursor >= rows.length) cursor = rows.length - 1;
      if (cursor < 0) cursor = 0;

      const lines: string[] = [];
      lines.push(
        `${ANSI.brand}${ANSI.bold} URLScanner Terminal UI v${APP_VERSION}${ANSI.reset}  ${ANSI.dim}│${ANSI.reset}  ${ANSI.green}${url}${ANSI.reset}`
      );
      lines.push(
        ` New: ${ANSI.bold}${counts.new_count}${ANSI.reset}  In Progress: ${counts.claimed_count}  Submitted: ${counts.submitted_count}  Valid: ${counts.valid_count}  CF Manual: ${counts.manual_count}  Archive: ${counts.blocked_count + counts.parked_count + counts.dead_count}`
      );

      const tabs: Array<{ id: DomainView; label: string }> = [
        { id: 'queue', label: `Triage Queue (${counts.queue_total})` },
        { id: 'manual', label: `CF Manual (${counts.manual_count})` },
        { id: 'archive', label: 'Archive' },
      ];
      const tabStr = tabs
        .map((t) =>
          t.id === view
            ? `${ANSI.selectedBg} ${t.label} ${ANSI.reset}`
            : `${ANSI.dim} ${t.label} ${ANSI.reset}`
        )
        .join(' ');
      lines.push(` ${tabStr}`);
      lines.push(`${ANSI.dim}${'─'.repeat(cols)}${ANSI.reset}`);

      const domainW = 30;
      const scoreW = 5;
      const statusW = 12;
      const titleW = Math.max(18, cols - domainW - scoreW - statusW - 9);

      lines.push(
        `  ${ANSI.dim}${padEnd('Domain', domainW)} ${padStart('Score', scoreW)}  ${padEnd('Status', statusW)} ${padEnd('Title / Notes', titleW)}${ANSI.reset}`
      );

      const visibleRows = Math.max(8, (process.stdout.rows || 28) - 10);
      const startIdx = Math.max(0, cursor - Math.floor(visibleRows / 2));
      const slice = rows.slice(startIdx, startIdx + visibleRows);

      if (slice.length === 0) {
        lines.push(
          '',
          `  ${ANSI.dim}No domains in this tab yet. Press [n] Seed Pivot or [i] Import URLs.${ANSI.reset}`
        );
      } else {
        slice.forEach((item, i) => {
          const realIdx = startIdx + i;
          const selected = realIdx === cursor;
          const rawStatus = view === 'queue' ? item.triage_status : item.health_status;
          const statusLabel = rawStatus === 'claimed' ? 'in-progress' : rawStatus;
          const titleOrNote = item.page_title || item.detection_notes || '-';
          const rowText = `${padEnd(item.normalized_domain, domainW)} ${padStart(String(item.confidence_score), scoreW)}  ${padEnd(statusLabel, statusW)} ${padEnd(titleOrNote, titleW)}`;
          if (selected) {
            lines.push(`${ANSI.selectedBg}▸ ${rowText}${ANSI.reset}`);
          } else {
            lines.push(`  ${rowText}`);
          }
        });
      }

      lines.push('');
      lines.push(`${ANSI.dim}${'─'.repeat(cols)}${ANSI.reset}`);

      if (inputMode) {
        const promptTitle =
          inputMode === 'pivot'
            ? 'Seed Pivot (enter URL or brand name): '
            : 'Quick Import (enter URLs separated by space/comma): ';
        lines.push(` ${ANSI.amber}${promptTitle}${ANSI.reset}${inputBuffer}█`);
        lines.push(` ${ANSI.dim}Enter submit · Esc cancel${ANSI.reset}`);
      } else {
        lines.push(` ${ANSI.cyan}${statusBanner}${ANSI.reset}`);
        lines.push(
          ` ${ANSI.dim}[j/k] Select  [c] Copy&Mark  [o] Open  [s/v/d/r] Status  [p] Pivot  [n] New Seed  [i] Import  [Tab] Switch Tab  [m] Menu  [q] Exit${ANSI.reset}`
        );
      }

      process.stdout.write(ANSI.clearScreen + lines.join('\n'));
    } finally {
      rendering = false;
    }
  };

  return new Promise<'menu' | 'exit'>((resolve) => {
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    process.stdout.write(ANSI.altBufferEnter + ANSI.hideCursor);
    void render();

    let refreshing = false;
    const refreshTimer = setInterval(() => {
      if (!inputMode && !refreshing) {
        refreshing = true;
        void loadRows()
          .then((nextRows) => {
            rows = nextRows;
            return render();
          })
          .finally(() => {
            refreshing = false;
          });
      }
    }, 2000);

    const cleanup = () => {
      clearInterval(refreshTimer);
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write(ANSI.showCursor + ANSI.altBufferExit);
    };

    const setTriage = async (status: TriageStatus) => {
      const target = rows[cursor];
      if (!target) return;
      await ctx.db.updateDomainTriage(target.id, { triage_status: status });
      statusBanner = `${target.normalized_domain} → ${status}`;
      rows = await loadRows();
      await render();
    };

    const handleKey = async (s: string) => {
      if (inputMode) {
        if (s === '\x1b') {
          inputMode = null;
          inputBuffer = '';
          statusBanner = 'Cancelled.';
          await render();
          return;
        }
        if (s === '\r' || s === '\n') {
          const val = inputBuffer.trim();
          const mode = inputMode;
          inputMode = null;
          inputBuffer = '';
          if (val) {
            if (mode === 'pivot') {
              await ctx.jobs.startPivotJob({ seed: val, sources: ['crtsh', 'urlscan', 'html'] });
              statusBanner = `Seed Pivot started for "${val}"`;
            } else {
              const bl = await ctx.db.getBlacklistSet();
              const urls = extractUrlsFromText(val);
              const ids: number[] = [];
              for (const u of urls) {
                const n = normalizeCandidate(u, bl);
                if (n.ok) {
                  const res = await ctx.db.insertDomainIgnore({
                    normalized_domain: n.normalized_domain,
                    original_url: n.original_url,
                    source_type: 'bulk_import',
                    source_seed: 'tui_import',
                  });
                  if (res.inserted && res.id !== null) ids.push(res.id);
                }
              }
              if (ids.length > 0) await ctx.jobs.startValidationJob(ids, 'TUI Quick Import');
              statusBanner = `Imported ${ids.length} new domains to validation queue.`;
              rows = await loadRows();
            }
          }
          await render();
          return;
        }
        if (s === '\x7f' || s === '\b') {
          inputBuffer = inputBuffer.slice(0, -1);
          await render();
          return;
        }
        if (s >= ' ') {
          inputBuffer += s;
          await render();
        }
        return;
      }

      if (s === '\x03' || s === 'q') {
        cleanup();
        resolve('exit');
        return;
      }
      if (s === 'm' || s === '\x1b') {
        cleanup();
        resolve('menu');
        return;
      }
      if (s === '\t') {
        const order: DomainView[] = ['queue', 'manual', 'archive'];
        view = order[(order.indexOf(view) + 1) % order.length]!;
        cursor = 0;
        rows = await loadRows();
        await render();
        return;
      }
      if (s === 'j' || s === '\x1b[B') {
        if (cursor < rows.length - 1) cursor++;
        await render();
        return;
      }
      if (s === 'k' || s === '\x1b[A') {
        if (cursor > 0) cursor--;
        await render();
        return;
      }
      if (s === 'c') {
        const target = rows[cursor];
        if (!target) return;
        const settings = await ctx.db.getSettings();
        await ctx.db.claimDomain(target.id, settings.claimer_name);
        const text = formatCopyUrl(target.normalized_domain, settings.copy_format);
        const copied = copyToClipboard(text);
        statusBanner = copied
          ? `Copied & Marked In Progress: ${text}`
          : `Marked In Progress (${text}) — OS clipboard utility not found`;
        rows = await loadRows();
        await render();
        return;
      }
      if (s === 'o') {
        const target = rows[cursor];
        if (!target) return;
        openBrowser(target.final_url || `https://${target.normalized_domain}`);
        statusBanner = `Opening ${target.normalized_domain} in browser`;
        await render();
        return;
      }
      if (s === 's') {
        await setTriage('submitted');
        return;
      }
      if (s === 'v') {
        await setTriage('valid');
        return;
      }
      if (s === 'd') {
        await setTriage('duplicate');
        return;
      }
      if (s === 'r') {
        await setTriage('rejected');
        return;
      }
      if (s === 'p') {
        const target = rows[cursor];
        if (!target) return;
        await ctx.jobs.startPivotJob({
          seed: target.normalized_domain,
          sources: ['crtsh', 'urlscan', 'html'],
          knownIp: target.ip_address,
          knownTitle: target.page_title,
        });
        statusBanner = `1-hop pivot started for ${target.normalized_domain}`;
        await render();
        return;
      }
      if (s === 'n') {
        inputMode = 'pivot';
        inputBuffer = '';
        await render();
        return;
      }
      if (s === 'i') {
        inputMode = 'import';
        inputBuffer = '';
        await render();
      }
    };

    const onData = (buf: Buffer) => {
      void handleKey(buf.toString('utf8'));
    };

    stdin.on('data', onData);
  });
}
