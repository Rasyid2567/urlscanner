export const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  amber: '\x1b[38;5;209m',
  brand: '\x1b[38;5;43m',
  green: '\x1b[38;5;78m',
  cyan: '\x1b[38;5;37m',
  red: '\x1b[38;5;203m',
  yellow: '\x1b[38;5;221m',
  selectedBg: '\x1b[48;5;153m\x1b[38;5;16m',
  clearScreen: '\x1b[2J\x1b[H',
  altBufferEnter: '\x1b[?1049h',
  altBufferExit: '\x1b[?1049l',
  hideCursor: '\x1b[?25l',
  showCursor: '\x1b[?25h',
};

export function padEnd(str: string, width: number): string {
  if (str.length >= width) return str.slice(0, width - 1) + (width > 1 ? '…' : '');
  return str + ' '.repeat(width - str.length);
}

export function padStart(str: string, width: number): string {
  if (str.length >= width) return str.slice(0, width);
  return ' '.repeat(width - str.length) + str;
}
