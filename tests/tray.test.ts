import { describe, expect, it } from 'vitest';
import { ANSI } from '../src/tui/ansi.js';
import { renderLauncherMenu } from '../src/tui/launcher.js';
import { shouldEnableTray } from '../src/tui/tray.js';
import {
  getTrayIconForPlatform,
  TRAY_ICON_ICO_BASE64,
  TRAY_ICON_PNG_BASE64,
} from '../src/tui/trayIcon.js';

describe('system tray', () => {
  it('generates a valid 64x64 RGBA PNG icon for Linux and macOS', () => {
    const buf = Buffer.from(TRAY_ICON_PNG_BASE64, 'base64');
    // PNG magic signature
    expect(Array.from(buf.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    // IHDR chunk starts at byte 8: length=13, type='IHDR', width=64, height=64
    expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
    expect(buf.readUInt32BE(16)).toBe(64);
    expect(buf.readUInt32BE(20)).toBe(64);
    expect(buf[25]).toBe(6); // RGBA color type
  });

  it('generates a valid 32x32 32-bit BGRA Windows ICO icon', () => {
    const buf = Buffer.from(TRAY_ICON_ICO_BASE64, 'base64');
    expect(buf.readUInt16LE(0)).toBe(0); // reserved
    expect(buf.readUInt16LE(2)).toBe(1); // icon type
    expect(buf.readUInt16LE(4)).toBe(1); // image count
    expect(buf[6]).toBe(32); // width
    expect(buf[7]).toBe(32); // height
    expect(buf.readUInt16LE(12)).toBe(32); // bpp
    // BITMAPINFOHEADER at offset 22
    expect(buf.readUInt32LE(22)).toBe(40);
    expect(buf.readInt32LE(26)).toBe(32);
    expect(buf.readInt32LE(30)).toBe(64); // 2x height (XOR + AND)
    expect(buf.readUInt16LE(36)).toBe(32);
  });

  it('selects platform-appropriate tray icons', () => {
    expect(getTrayIconForPlatform('win32')).toBe(TRAY_ICON_ICO_BASE64);
    expect(getTrayIconForPlatform('linux')).toBe(TRAY_ICON_PNG_BASE64);
    expect(getTrayIconForPlatform('darwin')).toBe(TRAY_ICON_PNG_BASE64);
  });

  it('determines tray availability cleanly across platforms and flags', () => {
    expect(shouldEnableTray({ noTray: true, platform: 'win32', env: {} })).toBe(false);
    expect(shouldEnableTray({ platform: 'win32', env: {} })).toBe(true);
    expect(shouldEnableTray({ platform: 'darwin', env: {} })).toBe(true);
    expect(shouldEnableTray({ platform: 'linux', env: {} })).toBe(false);
    expect(shouldEnableTray({ platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-1' } })).toBe(true);
    expect(shouldEnableTray({ platform: 'linux', env: { DISPLAY: ':0' } })).toBe(true);
  });

  it('renders Choose Interface menu in green/teal with Settings (Database) item', () => {
    const fresh = renderLauncherMenu('http://localhost:3847', 0, false, 'sqlite');
    expect(fresh).toContain(ANSI.brand);
    expect(fresh).not.toContain(ANSI.amber);
    expect(fresh).toContain('Web UI (Open in Browser)');
    expect(fresh).toContain('Terminal UI (Interactive CLI)');
    expect(fresh).toContain('Hide to Tray (Background)');
    expect(fresh).toContain('Settings (Database: SQLite)');
    expect(fresh).toContain('Exit');

    const running = renderLauncherMenu('http://localhost:3847', 0, true, 'supabase');
    expect(running).toContain('(running in background)');
    expect(running).toContain('Supabase Postgres');
    expect(running).toContain('Settings (Database: Supabase)');
  });
});
