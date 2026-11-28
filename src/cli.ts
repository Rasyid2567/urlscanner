import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { APP_VERSION, DEFAULT_HOST, DEFAULT_PORT } from './config.js';
import {
  createDatabase,
  loadDatabaseConfig,
  type DatabaseAdapter,
  type DatabaseConfig,
} from './db.js';
import { createApp, createContext, startHttpServer } from './server.js';
import { openBrowser } from './tui/browser.js';
import { runDatabaseSettingsMenu } from './tui/dbSettings.js';
import { runInteractiveTui } from './tui/interactive.js';
import { runLauncherMenu, runWebWaitingLoop } from './tui/launcher.js';
import { shouldEnableTray, startSystemTray, type TrayHandle } from './tui/tray.js';

interface PidInfo {
  pid: number;
  port: number;
  host: string;
  dataDir: string;
  startedAt: string;
}

function defaultDataDir(): string {
  return process.env.URLSCANNER_DATA_DIR || path.join(os.homedir(), '.urlscanner');
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readPidFile(pidPath: string): PidInfo | null {
  try {
    if (!fs.existsSync(pidPath)) return null;
    const info = JSON.parse(fs.readFileSync(pidPath, 'utf8')) as PidInfo;
    if (info && typeof info.pid === 'number' && isProcessAlive(info.pid)) {
      return info;
    }
    fs.rmSync(pidPath, { force: true });
    return null;
  } catch {
    return null;
  }
}

function printHelp(): void {
  console.log(`URLScanner v${APP_VERSION} — Local URL Scanner & OSINT Triage Workbench

Usage:
  urlscanner [options]
  urlscanner status [--data-dir <path>]
  urlscanner stop   [--data-dir <path>]

Options:
  -p, --port <port>       HTTP port (default: ${DEFAULT_PORT})
      --host <host>       Bind host (default: ${DEFAULT_HOST})
      --data-dir <path>   Local data directory (default: ~/.urlscanner)
      --web               Open Web UI directly (skip Choose Interface menu)
      --tui               Open Interactive Terminal UI directly
      --no-open           Do not auto-open browser in Web UI mode
      --no-menu           Run headless server without interactive terminal menu
      --no-tray           Disable system tray icon in background daemon mode
      --daemon            Run in background daemon mode
  -v, --version           Print version
  -h, --help              Show this help message
`);
}

async function waitForHealth(url: string, timeoutMs = 6000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`${url}/api/health`);
      if (resp.ok) return true;
    } catch {
      // Retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

async function checkExistingUrlScanner(host: string, port: number): Promise<boolean> {
  try {
    const resp = await fetch(`http://${host}:${port}/api/health`, {
      signal: AbortSignal.timeout(800),
    });
    if (!resp.ok) return false;
    const data = (await resp.json()) as { status?: string; counts?: unknown };
    return data?.status === 'ok' && typeof data.counts === 'object';
  } catch {
    return false;
  }
}

async function handleStatus(dataDir: string): Promise<void> {
  const pidPath = path.join(dataDir, 'server.pid');
  const info = readPidFile(pidPath);
  if (!info) {
    console.log('URLScanner daemon is not running.');
    return;
  }
  const url = `http://${info.host}:${info.port}`;
  const healthy = await waitForHealth(url, 1500);
  console.log(`URLScanner daemon running (PID ${info.pid}) at ${url} [${healthy ? 'healthy' : 'unresponsive'}]`);
  console.log(`Data dir: ${info.dataDir}`);
}

async function handleStop(dataDir: string): Promise<boolean> {
  const pidPath = path.join(dataDir, 'server.pid');
  const info = readPidFile(pidPath);
  if (!info) {
    console.log('URLScanner daemon is not running.');
    return false;
  }
  try {
    process.kill(info.pid, 'SIGTERM');
  } catch {
    // Ignore
  }
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline && isProcessAlive(info.pid)) {
    await new Promise((r) => setTimeout(r, 150));
  }
  fs.rmSync(pidPath, { force: true });
  console.log(`Stopped URLScanner daemon (PID ${info.pid}).`);
  return true;
}

async function spawnDaemon(
  host: string,
  port: number,
  dataDir: string,
  noTray = false
): Promise<void> {
  fs.mkdirSync(dataDir, { recursive: true });
  const logPath = path.join(dataDir, 'server.log');
  const logFd = fs.openSync(logPath, 'a');

  const scriptPath = process.argv[1]!;
  const args = [
    scriptPath,
    '--daemon',
    '--host',
    host,
    '--port',
    String(port),
    '--data-dir',
    dataDir,
  ];
  if (noTray) {
    args.push('--no-tray');
  }

  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
  });
  child.unref();

  const url = `http://${host === '127.0.0.1' ? 'localhost' : host}:${port}`;
  const ok = await waitForHealth(`http://${host}:${port}`, 6000);
  if (ok) {
    const trayEnabled = shouldEnableTray({ noTray });
    console.log(`\n🚀 URLScanner running in background (PID ${child.pid})`);
    console.log(`   Dashboard : ${url}`);
    console.log(
      `   Tray      : ${trayEnabled ? 'Enabled (Open Dashboard / Quit)' : noTray ? 'Disabled (--no-tray)' : 'Headless'}`
    );
    console.log(`   Log       : ${logPath}`);
    console.log(`   Manage    : urlscanner status | urlscanner stop\n`);
  } else {
    console.error(`Failed to start daemon. Check logs at ${logPath}`);
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: 'string', short: 'p' },
      host: { type: 'string' },
      'data-dir': { type: 'string' },
      web: { type: 'boolean', default: false },
      tui: { type: 'boolean', default: false },
      'no-open': { type: 'boolean', default: false },
      'no-menu': { type: 'boolean', default: false },
      'no-tray': { type: 'boolean', default: false },
      daemon: { type: 'boolean', default: false },
      version: { type: 'boolean', short: 'v', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    printHelp();
    return;
  }
  if (values.version) {
    console.log(APP_VERSION);
    return;
  }

  const dataDir = path.resolve(values['data-dir'] || defaultDataDir());
  const subcommand = positionals[0];

  if (subcommand === 'status') {
    await handleStatus(dataDir);
    return;
  }
  if (subcommand === 'stop') {
    await handleStop(dataDir);
    return;
  }

  const host = values.host || DEFAULT_HOST;
  const port = Number.parseInt(values.port || String(DEFAULT_PORT), 10) || DEFAULT_PORT;
  const displayHost = host === '127.0.0.1' ? 'localhost' : host;

  const alreadyRunning = !values.daemon && (await checkExistingUrlScanner(host, port));

  let dbConfig: DatabaseConfig = loadDatabaseConfig(dataDir);
  let db: DatabaseAdapter;
  while (true) {
    try {
      db = await createDatabase(dbConfig, dataDir);
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (values.daemon || values['no-menu'] || !process.stdin.isTTY || !process.stdout.isTTY) {
        console.error(`Failed to connect to ${dbConfig.provider} database: ${msg}`);
        process.exit(1);
      }
      const res = await runDatabaseSettingsMenu({
        dataDir,
        initialConfig: dbConfig,
        startupError: `Database connection failed (${dbConfig.provider}): ${msg}`,
        recoveryMode: true,
      });
      dbConfig = res.config;
      if (res.exitRequested) {
        process.exit(0);
      }
    }
  }

  const ctx = await createContext(db, { dbConfig, dataDir });
  const app = createApp(ctx);

  let started: Awaited<ReturnType<typeof startHttpServer>> | null = null;
  if (!alreadyRunning) {
    try {
      started = await startHttpServer(app, host, port);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EADDRINUSE') {
        console.error(
          `Port ${port} is already in use by another application. Try: urlscanner --port ${port + 1}`
        );
      } else {
        console.error(err);
      }
      await ctx.db.close().catch(() => {});
      process.exitCode = 1;
      return;
    }
  }

  const activePort = started ? started.port : port;
  const serverUrl = `http://${displayHost}:${activePort}`;

  const pidPath = path.join(dataDir, 'server.pid');
  if (values.daemon) {
    const pidInfo: PidInfo = {
      pid: process.pid,
      port: activePort,
      host,
      dataDir,
      startedAt: new Date().toISOString(),
    };
    fs.writeFileSync(pidPath, JSON.stringify(pidInfo, null, 2));
  }

  let trayHandle: TrayHandle | null = null;
  let shuttingDown = false;

  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    void trayHandle?.kill();
    try {
      started?.server.close();
    } catch {
      // Ignore
    }
    if (values.daemon) {
      fs.rmSync(pidPath, { force: true });
    }
    void ctx.db.close().catch(() => {});
  };

  process.on('SIGINT', () => {
    shutdown();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    shutdown();
    process.exit(0);
  });

  if (values.daemon) {
    console.log(
      `URLScanner v${APP_VERSION} listening on ${serverUrl} (DB: ${ctx.db.provider} · ${ctx.db.locationLabel})`
    );
    trayHandle = await startSystemTray({
      serverUrl,
      port: activePort,
      noTray: values['no-tray'],
      onQuit: () => {
        shutdown();
        setTimeout(() => process.exit(0), 150);
      },
    });
    return;
  }

  if (values['no-menu']) {
    if (alreadyRunning) {
      console.log(`URLScanner is already running on ${serverUrl}`);
      if (values.web && !values['no-open']) {
        openBrowser(serverUrl);
      }
      await ctx.db.close().catch(() => {});
      return;
    }
    console.log(
      `URLScanner v${APP_VERSION} listening on ${serverUrl} (DB: ${ctx.db.provider} · ${ctx.db.locationLabel})`
    );
    if (values.web && !values['no-open']) {
      openBrowser(serverUrl);
    }
    return;
  }

  let mode: 'menu' | 'web' | 'tui' = values.tui ? 'tui' : values.web ? 'web' : 'menu';
  let firstWebOpen = !values['no-open'];

  while (true) {
    if (mode === 'menu') {
      const choice = await runLauncherMenu(serverUrl, {
        alreadyRunning,
        dbProvider: ctx.dbConfig.provider,
      });
      if (choice === 'exit') {
        shutdown();
        process.exit(0);
      }
      if (choice === 'stop') {
        shutdown();
        await handleStop(dataDir);
        process.exit(0);
      }
      if (choice === 'settings') {
        const res = await runDatabaseSettingsMenu({
          dataDir,
          initialConfig: ctx.dbConfig,
          onApplyConfig: async (nextConfig) => {
            if (alreadyRunning) {
              const resp = await fetch(`http://${host}:${port}/api/settings/database`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(nextConfig),
              });
              if (!resp.ok) {
                const body = (await resp.json().catch(() => ({}))) as { error?: string };
                throw new Error(body.error || `HTTP ${resp.status}`);
              }
            }
            await ctx.switchDatabase(nextConfig);
          },
        });
        ctx.dbConfig = res.config;
        continue;
      }
      if (choice === 'daemon') {
        shutdown();
        if (alreadyRunning) {
          await handleStop(dataDir);
          await new Promise((r) => setTimeout(r, 300));
        }
        await spawnDaemon(host, activePort, dataDir, values['no-tray']);
        process.exit(0);
      }
      mode = choice;
    }

    if (mode === 'web') {
      const next = await runWebWaitingLoop(serverUrl, ctx, firstWebOpen);
      firstWebOpen = true;
      if (next === 'exit') {
        shutdown();
        process.exit(0);
      }
      mode = next;
    }

    if (mode === 'tui') {
      const next = await runInteractiveTui(serverUrl, ctx);
      if (next === 'exit') {
        shutdown();
        process.exit(0);
      }
      mode = 'menu';
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
