import { spawn } from 'node:child_process';

export function openBrowser(url: string): boolean {
  try {
    const platform = process.platform;
    let cmd = 'xdg-open';
    let args = [url];
    if (platform === 'darwin') {
      cmd = 'open';
      args = [url];
    } else if (platform === 'win32') {
      cmd = 'cmd';
      args = ['/c', 'start', '', url];
    }
    const child = spawn(cmd, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
