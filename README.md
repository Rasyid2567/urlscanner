# URLScanner (`@rasyid2567/urlscanner`)

[![CI](https://github.com/Rasyid2567/urlscanner/actions/workflows/ci.yml/badge.svg)](https://github.com/Rasyid2567/urlscanner/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/%40rasyid2567%2Furlscanner?color=0d9488)](https://www.npmjs.com/package/@rasyid2567/urlscanner)
[![Node.js >= 22.5](https://img.shields.io/badge/node-%3E%3D22.5.0-0d9488)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Zero-setup local **URL Scanner**, **Recursive Deep OSINT Seed Pivoter**, **Layered Block Validator**, and **Triage Workbench** built with 100% pure Node.js & TypeScript (`node:sqlite`, Hono, React 19, Vite, Tailwind CSS v4). Runs locally with Web UI, Interactive Terminal UI, and a cross-platform System Tray daemon.

---

## Screenshots

| Triage Queue (Light Mode) | Pivot & Import (Dark Mode) |
| --- | --- |
| ![Triage Queue Light Mode](docs/screenshots/triage-queue-light.png) | ![Pivot & Import Dark Mode](docs/screenshots/pivot-import-dark.png) |

---

## Requirements

- **Node.js >= 22.5.0** (uses built-in `node:sqlite`, zero native C++ build / `node-gyp`)

## Quick Start

```bash
npx @rasyid2567/urlscanner
```

Or install globally:

```bash
npm install -g @rasyid2567/urlscanner
urlscanner
```

Running `urlscanner` opens the **Choose Interface** launcher:
- **Web UI (Open in Browser)** — Opens the workbench at `http://localhost:3847`
- **Terminal UI (Interactive CLI)** — Keyboard-driven triage directly in your terminal
- **Hide to Tray (Background)** — Detaches to background with a native System Tray icon (**Open Dashboard** / **Quit**) on Linux, Windows & macOS
- **Settings (Database)** — Switch between local **SQLite** and **Supabase Postgres**, test connectivity, or run safe-merge migrations right from the CLI

---

## Key Features

- **Seed Pivoting & Recursive Deep Auto-Pivot (OSINT):**
  - **Multi-Hop BFS Auto-Pivot** — Optional recursive wave-by-wave discovery that follows redirects, outbound links, and OSINT mirrors with automatic brand/IP/title deduplication and configurable guardrails (`max_depth`, `max_domains`, `min_score`)
  - **CRT.sh Scraper** — Pulls related domains from Certificate Transparency logs
  - **URLScan.io API v1 Search** — Searches indexed domains/titles/IPs (works without an API key; optional API key in Settings enables leading-wildcard searches)
  - **HTML, Redirect & AMP Extractor** — Traces 301/302 redirects, `amphtml`/`canonical`, and outbound Login/Register/Alt links while stripping CDNs and static assets
  - **Bulk Import Auto-Pivot & Live Stop** — Optionally chain recursive pivoting onto bulk imports and cancel running jobs at any time
  - **1-Click Pivot** directly from any domain row or archive item
- **Bulk Import & PSL URL Normalizer:**
  - `tldts` eTLD+1 normalization with `allowPrivateDomains: true` (`*.pages.dev`, `*.blogspot.com`, `*.netlify.app`, etc. remain separate)
  - Strict `UNIQUE(normalized_domain)` deduplication and configurable domain blacklist
- **Layered Auto-Validator:**
  - Parallel HTTP checks, domain parking detection, 3-layer ISP/TrustPositif block detection (HTTP signature + configurable Indonesian filter DNS resolver + 1-click TrustPositif blocklist sync), and safe Cloudflare challenge tagging (`cf_challenge` → *Manual Check (CF)*)
- **Content Scorer (0–100):**
  - Weighted scoring across `<title>`, meta description, headings, body text, domain patterns, and AMP/CTA signals with editable keywords in Settings
- **Operational Web UI & Triage Workflow:**
  - Multi-language (**EN / ID / ES / JA**), **Light & Dark Mode**, status workflow (`new`, `claimed`, `submitted`, `valid`, `duplicate`, `rejected`), **1-Click Copy & Mark**, Detail Inspector Drawer, Filtered Archive, and TXT/CSV export
- **Flexible Database Backend (SQLite & Supabase Postgres):**
  - Choose between zero-setup local **SQLite** (`~/.urlscanner/scanner.db`) or a shared **Supabase Postgres** database via Connection String (`~/.urlscanner/config.json` or `URLSCANNER_DB_PROVIDER` / `URLSCANNER_DATABASE_URL`)
  - Includes **Database Settings** in both the CLI Launcher and Web UI (`Settings → Database`) with connection testing, live hot-swap, and bidirectional safe-merge migration (`SQLite ↔ Supabase`)
- **Cross-Platform System Tray:**
  - Native tray icon on **Linux (Wayland/X11)**, **Windows (10/11)**, and **macOS** with **Open Dashboard** and **Quit**, plus graceful headless fallback when `DISPLAY`/`WAYLAND_DISPLAY` is absent or `--no-tray` is passed

---

## CLI Usage & Flags

| Command / Flag | Description |
| --- | --- |
| `urlscanner` | Open the **Choose Interface** launcher (re-attaches cleanly if daemon is already running) |
| `urlscanner --web` | Launch server and open Web UI directly |
| `urlscanner --tui` | Launch Interactive Terminal UI directly |
| `urlscanner --no-menu --no-open` | Run headless HTTP/API server without interactive menu |
| `urlscanner --daemon` | Run background daemon with System Tray icon |
| `urlscanner --daemon --no-tray` | Run background daemon without System Tray icon |
| `urlscanner -p, --port <port>` | Custom HTTP port (default: `3847`) |
| `urlscanner --host <host>` | Bind host (default: `127.0.0.1`) |
| `urlscanner --data-dir <path>` | Custom SQLite storage directory (default: `~/.urlscanner`) |
| `urlscanner status` | Check background daemon PID, health, and data directory |
| `urlscanner stop` | Stop background daemon and remove tray icon |

### Triage Keyboard Shortcuts (Web UI & TUI)

| Key | Action |
| --- | --- |
| `j` / `k` (or `↓` / `↑`) | Move row selection |
| `c` | Copy URL & mark **In Progress** |
| `o` | Open URL in new browser tab |
| `s` / `v` / `d` / `r` | Mark as **Submitted** / **Valid** / **Duplicate** / **Rejected** |
| `Enter` | Open Detail Inspector Drawer |
| `?` | Toggle shortcut bar |

---

## Local Development

```bash
git clone https://github.com/Rasyid2567/urlscanner.git
cd urlscanner
npm install
npm run dev        # Backend watch (:3847) + Vite dev server (:5173)
npm run typecheck  # TypeScript check (tsc --noEmit)
npm test           # Vitest unit & API integration tests
npm run build      # Build dist/cli.js + dist/web/
```

---

## Privacy, Security & Ethical Scope

- Binds to `127.0.0.1` by default and stores all data locally in SQLite (`~/.urlscanner/scanner.db`). No external telemetry.
- Uses standard HTTP/OSINT endpoints only; **never** attempts to bypass CAPTCHAs, proof-of-work gates, or anti-bot protections.

---

## Contributing & Security

- Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
- To report a security issue, see [SECURITY.md](SECURITY.md).
- Release history is tracked in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE) © 2026 Rasyid2567
