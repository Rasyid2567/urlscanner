import readline from 'node:readline/promises';
import {
  getSqliteDbPath,
  isValidPostgresUri,
  maskDatabaseUrl,
  migrateDatabase,
  saveDatabaseConfig,
  testDatabaseConnection,
  type DatabaseConfig,
  type MigrationDirection,
} from '../db.js';
import { ANSI } from './ansi.js';

export interface DatabaseSettingsMenuOptions {
  dataDir: string;
  initialConfig: DatabaseConfig;
  startupError?: string;
  recoveryMode?: boolean;
  onApplyConfig?: (nextConfig: DatabaseConfig) => Promise<void>;
}

export interface DatabaseSettingsMenuResult {
  config: DatabaseConfig;
  exitRequested: boolean;
}

type SettingsAction =
  | 'switch_provider'
  | 'set_uri'
  | 'test_connection'
  | 'migrate_to_supabase'
  | 'migrate_to_sqlite'
  | 'back'
  | 'exit';

async function promptLine(promptText: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return await rl.question(promptText);
  } finally {
    rl.close();
  }
}

export async function runDatabaseSettingsMenu(
  opts: DatabaseSettingsMenuOptions
): Promise<DatabaseSettingsMenuResult> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return { config: opts.initialConfig, exitRequested: false };
  }

  let config: DatabaseConfig = {
    provider: opts.initialConfig.provider,
    supabase_url: opts.initialConfig.supabase_url,
  };
  let statusMessage = opts.startupError ?? '';
  let statusTone: 'info' | 'ok' | 'error' = opts.startupError ? 'error' : 'info';
  let selected = 0;
  let busy = false;

  const getItems = (): Array<{ key: SettingsAction; label: string }> => {
    const nextProvider = config.provider === 'sqlite' ? 'Supabase' : 'SQLite';
    const items: Array<{ key: SettingsAction; label: string }> = [
      { key: 'switch_provider', label: `Switch Provider → ${nextProvider}` },
      { key: 'set_uri', label: 'Set Supabase Postgres URI' },
      { key: 'test_connection', label: 'Test Supabase Connection' },
      { key: 'migrate_to_supabase', label: 'Migrate Data: SQLite → Supabase (Safe Merge)' },
      { key: 'migrate_to_sqlite', label: 'Migrate Data: Supabase → SQLite (Safe Merge)' },
      {
        key: 'back',
        label: opts.recoveryMode ? 'Retry Connection & Start Server' : 'Back to Main Menu',
      },
    ];
    if (opts.recoveryMode) {
      items.push({ key: 'exit', label: 'Exit' });
    }
    return items;
  };

  const draw = () => {
    const divider = `${ANSI.brand}============================================${ANSI.reset}`;
    const items = getItems();
    const providerLabel =
      config.provider === 'supabase'
        ? `${ANSI.green}Supabase Postgres${ANSI.reset}`
        : `${ANSI.green}SQLite (Local)${ANSI.reset}`;
    const maskedUri = config.supabase_url
      ? maskDatabaseUrl(config.supabase_url)
      : `${ANSI.dim}(not set)${ANSI.reset}`;

    const lines = [
      '',
      divider,
      `  ${ANSI.brand}${ANSI.bold}Database Settings${ANSI.reset}`,
      `  ● ${ANSI.dim}Active  :${ANSI.reset} ${providerLabel}`,
      `  ● ${ANSI.dim}SQLite  :${ANSI.reset} ${ANSI.dim}${getSqliteDbPath(opts.dataDir)}${ANSI.reset}`,
      `  ● ${ANSI.dim}Supabase:${ANSI.reset} ${maskedUri}`,
      divider,
      '',
    ];

    items.forEach((item, idx) => {
      if (idx === selected) {
        lines.push(` ${ANSI.selectedBg} ★ ${item.label} ${ANSI.reset}`);
      } else {
        lines.push(`  ${ANSI.dim}☆${ANSI.reset} ${item.label}`);
      }
    });

    if (statusMessage) {
      const color =
        statusTone === 'error' ? ANSI.red : statusTone === 'ok' ? ANSI.green : ANSI.cyan;
      lines.push('', `  ${color}${statusMessage}${ANSI.reset}`);
    }

    lines.push(
      '',
      `${ANSI.dim}  Use ↑/↓ (or j/k) and Enter to select, Esc/b to go back${ANSI.reset}`,
      ''
    );
    process.stdout.write(ANSI.clearScreen + lines.join('\n'));
  };

  const stdin = process.stdin;

  return new Promise<DatabaseSettingsMenuResult>((resolve) => {
    const enterRawMode = () => {
      stdin.setRawMode(true);
      stdin.resume();
      process.stdout.write(ANSI.hideCursor);
    };

    const leaveRawMode = () => {
      stdin.setRawMode(false);
      process.stdout.write(ANSI.showCursor);
    };

    const cleanup = () => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write(ANSI.showCursor);
    };

    const runAction = async (action: SettingsAction) => {
      if (action === 'back') {
        cleanup();
        resolve({ config, exitRequested: false });
        return;
      }
      if (action === 'exit') {
        cleanup();
        resolve({ config, exitRequested: true });
        return;
      }

      busy = true;
      try {
        if (action === 'set_uri') {
          stdin.off('data', onData);
          leaveRawMode();
          process.stdout.write(
            `${ANSI.clearScreen}\n  ${ANSI.brand}${ANSI.bold}Set Supabase Postgres Connection String${ANSI.reset}\n` +
              `  ${ANSI.dim}Get this from Supabase Dashboard → Connect → Session Pooler / Direct URI.${ANSI.reset}\n` +
              `  ${ANSI.dim}Example: postgresql://postgres.[ref]:[password]@aws-0-...pooler.supabase.com:5432/postgres${ANSI.reset}\n` +
              `  ${ANSI.dim}Leave blank and press Enter to cancel.${ANSI.reset}\n\n`
          );
          const input = (await promptLine('  Postgres URI: ')).trim();
          stdin.on('data', onData);
          enterRawMode();

          if (!input) {
            statusMessage = 'Cancelled URI update.';
            statusTone = 'info';
          } else if (!isValidPostgresUri(input)) {
            statusMessage = 'Invalid URI: must start with postgres:// or postgresql://';
            statusTone = 'error';
          } else {
            const nextConfig: DatabaseConfig = { ...config, supabase_url: input };
            if (config.provider === 'supabase' && opts.onApplyConfig && !opts.recoveryMode) {
              statusMessage = 'Testing new URI & reconnecting...';
              statusTone = 'info';
              draw();
              await opts.onApplyConfig(nextConfig);
            } else {
              saveDatabaseConfig(opts.dataDir, nextConfig);
            }
            config = nextConfig;
            statusMessage = 'Supabase Postgres URI saved.';
            statusTone = 'ok';
          }
        } else if (action === 'switch_provider') {
          const nextProvider = config.provider === 'sqlite' ? 'supabase' : 'sqlite';
          if (nextProvider === 'supabase' && !isValidPostgresUri(config.supabase_url)) {
            statusMessage = 'Set a valid Supabase Postgres URI first before switching.';
            statusTone = 'error';
          } else {
            const nextConfig: DatabaseConfig = { ...config, provider: nextProvider };
            if (opts.onApplyConfig && !opts.recoveryMode) {
              statusMessage = `Connecting to ${nextProvider}...`;
              statusTone = 'info';
              draw();
              await opts.onApplyConfig(nextConfig);
            } else {
              saveDatabaseConfig(opts.dataDir, nextConfig);
            }
            config = nextConfig;
            statusMessage =
              nextProvider === 'supabase'
                ? 'Switched active database to Supabase Postgres.'
                : 'Switched active database to SQLite (Local).';
            statusTone = 'ok';
          }
        } else if (action === 'test_connection') {
          statusMessage = 'Testing Supabase connection...';
          statusTone = 'info';
          draw();
          const res = await testDatabaseConnection(
            { provider: 'supabase', supabase_url: config.supabase_url },
            opts.dataDir
          );
          if (res.ok) {
            const domainNote =
              res.domain_count !== undefined ? `, ${res.domain_count} domain(s)` : '';
            statusMessage = `Supabase connected (${res.latency_ms}ms${domainNote}).`;
            statusTone = 'ok';
          } else {
            statusMessage = `Connection failed: ${res.error}`;
            statusTone = 'error';
          }
        } else if (action === 'migrate_to_supabase' || action === 'migrate_to_sqlite') {
          if (!isValidPostgresUri(config.supabase_url)) {
            statusMessage = 'Set a valid Supabase Postgres URI before migrating.';
            statusTone = 'error';
          } else {
            const direction: MigrationDirection =
              action === 'migrate_to_supabase' ? 'sqlite_to_supabase' : 'supabase_to_sqlite';
            statusMessage = `Migrating (${direction.replace(/_/g, ' ')})...`;
            statusTone = 'info';
            draw();
            const res = await migrateDatabase(direction, config, opts.dataDir);
            statusMessage =
              `Migration done — Domains: +${res.domains.inserted} (skip ${res.domains.skipped}), ` +
              `Jobs: +${res.jobs.inserted}, Keywords: +${res.keywords.inserted}, ` +
              `TrustPositif: +${res.trustpositif.inserted}`;
            statusTone = 'ok';
          }
        }
      } catch (err) {
        statusMessage = err instanceof Error ? err.message : String(err);
        statusTone = 'error';
      } finally {
        busy = false;
        draw();
      }
    };

    const onData = (buf: Buffer) => {
      if (busy) return;
      const items = getItems();
      const s = buf.toString('utf8');
      if (s === '\x03') {
        cleanup();
        resolve({ config, exitRequested: Boolean(opts.recoveryMode) });
        return;
      }
      if (s === '\x1b' || s === 'b' || s === 'q') {
        cleanup();
        resolve({ config, exitRequested: Boolean(opts.recoveryMode) });
        return;
      }
      if (s === '\r' || s === '\n') {
        const chosen = items[selected];
        if (chosen) void runAction(chosen.key);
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
      }
    };

    enterRawMode();
    draw();
    stdin.on('data', onData);
  });
}
