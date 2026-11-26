import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { openBrowser } from './browser.js';
import { getTrayIconForPlatform } from './trayIcon.js';

export interface TrayHandle {
  kill: () => Promise<void>;
}

export function shouldEnableTray(options: {
  noTray?: boolean;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}): boolean {
  if (options.noTray) return false;
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;

  if (platform === 'linux') {
    return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
  }
  return platform === 'win32' || platform === 'darwin';
}

function getBinName(platform: NodeJS.Platform): string | null {
  if (platform === 'win32') return 'tray_windows_release.exe';
  if (platform === 'darwin') return 'tray_darwin_release';
  if (platform === 'linux') return 'tray_linux_release';
  return null;
}

/**
 * systray2 invokes fs.chmod(binPath, '+x') which is ignored by Node.js on POSIX,
 * leaving unpacked traybin binaries non-executable (0644) on fresh npx/npm installs.
 * Pre-copying and applying numeric 0o755 avoids EACCES across read-only npx caches.
 */
function prepareExecutableCopyDir(): string | boolean {
  const binName = getBinName(process.platform);
  if (!binName) return true;

  try {
    const require = createRequire(import.meta.url);
    const entryPath = require.resolve('systray2');
    const pkgDir = path.dirname(entryPath);
    const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')) as {
      version?: string;
    };
    const version = pkgJson.version || '2.1.4';
    const srcBin = path.join(pkgDir, 'traybin', binName);

    const cacheRoot = path.join(os.homedir(), '.cache', 'node-systray');
    const destDir = path.join(cacheRoot, version);
    const destBin = path.join(destDir, binName);

    fs.mkdirSync(destDir, { recursive: true });
    if (!fs.existsSync(destBin)) {
      fs.copyFileSync(srcBin, destBin);
    }
    if (process.platform !== 'win32') {
      fs.chmodSync(destBin, 0o755);
    }
    return cacheRoot;
  } catch {
    return true;
  }
}

export async function startSystemTray(options: {
  serverUrl: string;
  port: number;
  onQuit: () => void;
  noTray?: boolean;
}): Promise<TrayHandle | null> {
  if (!shouldEnableTray({ noTray: options.noTray })) {
    return null;
  }

  let systray: {
    process?: { kill: (sig?: NodeJS.Signals | number) => boolean };
    killed?: boolean;
    ready: () => Promise<void>;
    onError: (cb: (err: Error) => void) => void;
    onClick: (cb: (action: { item?: { title?: string } }) => void) => Promise<unknown>;
    kill: (exitNode?: boolean) => Promise<void>;
  } | null = null;

  try {
    const copyDir = prepareExecutableCopyDir();
    const mod = await import('systray2');
    const SysTrayCtor =
      ((mod.default as unknown as { default?: typeof import('systray2').default })?.default ??
        mod.default) as typeof import('systray2').default;

    const statusItem = {
      title: `URLScanner (:${options.port})`,
      tooltip: options.serverUrl,
      checked: false,
      enabled: false,
    };
    const openItem = {
      title: 'Open Dashboard',
      tooltip: `Open ${options.serverUrl} in browser`,
      checked: false,
      enabled: true,
    };
    const quitItem = {
      title: 'Quit',
      tooltip: 'Stop URLScanner daemon',
      checked: false,
      enabled: true,
    };

    const items = SysTrayCtor.separator
      ? [statusItem, SysTrayCtor.separator, openItem, quitItem]
      : [statusItem, openItem, quitItem];

    systray = new SysTrayCtor({
      menu: {
        icon: getTrayIconForPlatform(),
        title: '',
        tooltip: `URLScanner — ${options.serverUrl}`,
        items,
      },
      debug: false,
      copyDir,
    });

    await Promise.race([
      systray.ready(),
      new Promise<void>((_, reject) =>
        setTimeout(() => reject(new Error('Tray initialization timed out')), 4000)
      ),
    ]);

    systray.onError((err) => {
      console.error(`Tray warning: ${err.message}`);
    });

    await systray.onClick((action) => {
      const clickedTitle = action.item?.title ?? '';
      if (clickedTitle === 'Open Dashboard') {
        openBrowser(options.serverUrl);
      } else if (clickedTitle === 'Quit') {
        options.onQuit();
      }
    });

    const activeTray = systray;
    return {
      kill: async () => {
        try {
          if (activeTray.process && !activeTray.killed) {
            await activeTray.kill(false);
          }
        } catch {
          try {
            activeTray.process?.kill('SIGKILL');
          } catch {
            // Ignore tray shutdown errors
          }
        }
      },
    };
  } catch (err) {
    try {
      systray?.process?.kill('SIGKILL');
    } catch {
      // Ignore cleanup errors
    }
    console.error(
      `System tray unavailable (${err instanceof Error ? err.message : String(err)}); running headless daemon.`
    );
    return null;
  }
}
