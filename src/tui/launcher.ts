import { APP_VERSION } from '../config.js';
import type { AppContext } from '../server.js';
import { ANSI } from './ansi.js';
import { openBrowser } from './browser.js';

export type LauncherChoice = 'web' | 'tui' | 'daemon' | 'stop' | 'exit';

export function getMenuItems(_alreadyRunning = false): Array<{ key: LauncherChoice; label: string }> {
  return [
    { key: 'web', label: 'Web UI (Open in Browser)' },
    { key: 'tui', label: 'Terminal UI (Interactive CLI)' },
    { key: 'daemon', label: 'Hide to Tray (Background)' },
    { key: 'exit', label: 'Exit' },
  ];
}

export function renderLauncherMenu(
  url: string,
  selectedIdx: number,
  alreadyRunning = false
): string {
  const divider = `${ANSI.brand}============================================${ANSI.reset}`;
  const items = getMenuItems(alreadyRunning);
  const statusSuffix = alreadyRunning ? ` ${ANSI.dim}(running in background)${ANSI.reset}` : '';

  const lines = [
    '',
    divider,
    `  ${ANSI.brand}${ANSI.bold}Choose Interface (v${APP_VERSION})${ANSI.reset}`,
    `  ● ${ANSI.dim}Server:${ANSI.reset} ${ANSI.green}${url}${ANSI.reset}${statusSuffix}`,
    divider,
    '',
  ];

  items.forEach((item, idx) => {
    if (idx === selectedIdx) {
      lines.push(` ${ANSI.selectedBg} ★ ${item.label} ${ANSI.reset}`);
    } else {
      lines.push(`  ${ANSI.dim}☆${ANSI.reset} ${item.label}`);
    }
  });

  lines.push('', `${ANSI.dim}  Use ↑/↓ (or j/k) and Enter to select, Ctrl+C to quit${ANSI.reset}`, '');
  return lines.join('\n');
}

export async function runLauncherMenu(
  url: string,
  options?: { alreadyRunning?: boolean }
): Promise<LauncherChoice> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return 'web';
  }

  const alreadyRunning = Boolean(options?.alreadyRunning);
  const items = getMenuItems(alreadyRunning);
  let selected = 0;

  const draw = () => {
    process.stdout.write(ANSI.clearScreen + renderLauncherMenu(url, selected, alreadyRunning));
  };

  return new Promise<LauncherChoice>((resolve) => {
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    process.stdout.write(ANSI.hideCursor);
    draw();

    const cleanup = () => {
      stdin.off('data', onData);
      if (!wasRaw) stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write(ANSI.showCursor);
    };

    const onData = (buf: Buffer) => {
      const s = buf.toString('utf8');
      if (s === '\x03' || s === 'q') {
        cleanup();
        resolve('exit');
        return;
      }
      if (s === '\r' || s === '\n') {
        cleanup();
        resolve(items[selected]!.key);
        return;
      }
      if (s === '\x1b[A' || s === 'k') {
        selected = (selected - 1 + items.length) % items.length;
        draw();
        return;
      }
      if (s === '\x1b[B' || s === 'j') {
        selected = (selected + 1) % items.length;
        draw();
        return;
      }
      if (s >= '1' && s <= String(items.length)) {
        const idx = Number.parseInt(s, 10) - 1;
        selected = idx;
        cleanup();
        resolve(items[selected]!.key);
      }
    };

    stdin.on('data', onData);
  });
}

export async function runWebWaitingLoop(
  url: string,
  ctx: AppContext,
  shouldOpen = true
): Promise<'tui' | 'menu' | 'exit'> {
  if (shouldOpen) {
    openBrowser(url);
  }

  const draw = () => {
    const counts = ctx.db.getQueueCounts();
    const divider = `${ANSI.brand}============================================${ANSI.reset}`;
    process.stdout.write(
      ANSI.clearScreen +
        [
          '',
          divider,
          `  ${ANSI.brand}${ANSI.bold}URLScanner Dashboard Active (v${APP_VERSION})${ANSI.reset}`,
          `  ● ${ANSI.dim}URL:${ANSI.reset} ${ANSI.green}${url}${ANSI.reset}`,
          divider,
          '',
          `  Ready Queue (New)      : ${ANSI.bold}${counts.new_count}${ANSI.reset}`,
          `  In Progress / Submitted: ${counts.claimed_count} / ${counts.submitted_count}`,
          `  Manual Check (CF)      : ${counts.manual_count}`,
          '',
          `  ${ANSI.dim}[b] Open Browser  [t] Terminal UI  [m] Menu  [q] Exit${ANSI.reset}`,
          '',
        ].join('\n')
    );
  };

  if (!process.stdin.isTTY) {
    return new Promise(() => {
      // Keep headless process running until SIGINT/SIGTERM
    });
  }

  return new Promise<'tui' | 'menu' | 'exit'>((resolve) => {
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    draw();

    const timer = setInterval(draw, 3000);

    const cleanup = () => {
      clearInterval(timer);
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
    };

    const onData = (buf: Buffer) => {
      const s = buf.toString('utf8').toLowerCase();
      if (s === '\x03' || s === 'q') {
        cleanup();
        resolve('exit');
      } else if (s === 'b') {
        openBrowser(url);
      } else if (s === 't') {
        cleanup();
        resolve('tui');
      } else if (s === 'm' || s === '\x1b') {
        cleanup();
        resolve('menu');
      }
    };

    stdin.on('data', onData);
  });
}
