import { spawnSync } from 'node:child_process';

export function copyToClipboard(text: string): boolean {
  const candidates: Array<{ cmd: string; args: string[] }> =
    process.platform === 'darwin'
      ? [{ cmd: 'pbcopy', args: [] }]
      : process.platform === 'win32'
        ? [{ cmd: 'clip', args: [] }]
        : [
            { cmd: 'wl-copy', args: [] },
            { cmd: 'xclip', args: ['-selection', 'clipboard'] },
            { cmd: 'xsel', args: ['--clipboard', '--input'] },
          ];

  for (const c of candidates) {
    try {
      const res = spawnSync(c.cmd, c.args, {
        input: text,
        encoding: 'utf8',
        timeout: 2000,
      });
      if (res.status === 0 && !res.error) {
        return true;
      }
    } catch {
      // Try next clipboard utility
    }
  }
  return false;
}
