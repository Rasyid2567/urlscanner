# Changelog

All notable changes to **URLScanner** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.2.0] - 2026-11-29

### Added
- **SQLite & Supabase Postgres Support:** Unified async `DatabaseAdapter` allowing direct use of local `node:sqlite` or a shared Supabase Postgres database via Connection String (`config.json` + `URLSCANNER_DB_PROVIDER` / `URLSCANNER_DATABASE_URL` env overrides), covering all 6 tables including chunked `UNNEST` TrustPositif sync.
- **CLI Launcher Database Settings & Startup Recovery:** Added `Settings (Database: SQLite | Supabase)` to the `Choose Interface` menu for provider switching, URI configuration (password-masked), connection testing, and safe-merge migrations, plus automatic recovery routing if Supabase is unreachable on startup.
- **Web UI Database Tab & Bidirectional Migration:** Added a localized (`EN / ID / ES / JA`) **Database** tab in Settings with live backend hot-swap, connection latency checks, and bidirectional safe-merge migration (`SQLite ↔ Supabase`).

## [1.1.1] - 2026-11-27

### Fixed
- Removed the 1,000-row truncation cap on TXT and CSV domain exports (`GET /api/domains/export`) so all matching rows are exported.

## [1.1.0] - 2026-11-27

### Added
- **Recursive Deep Auto-Pivot (Multi-Hop BFS):** Wave-by-wave discovery across redirects, outbound links, CRT.sh certificates, and URLScan.io IP/title mirrors until root domains are reached or configured limits are met.
- **Session Deduplication & Guardrails:** Deduplicates repeated CRT.sh brand, URLScan IP, and title queries per session, filters generic brand stopwords and ISP/parking noise, enforces configurable `osint_delay_ms`, `max_depth` (`0` = unlimited), `max_domains`, and `min_score_to_expand`.
- **Bulk Import Auto-Pivot & Live Job Cancellation:** Optional `auto_pivot` chaining on bulk imports, `POST /api/jobs/:id/cancel` endpoint, and Stop buttons in the Sidebar and Job History.
- **Domain Lineage Tracking:** Persists `pivot_depth` and `parent_domain` with automatic SQLite schema migration (`PRAGMA table_info`) and displays hop/parent metadata in the Triage Queue and Detail Inspector Drawer.

## [1.0.0] - 2026-11-26

### Added
- **Zero-setup CLI, TUI & Web UI** powered by built-in `node:sqlite`, Hono, React 19, Vite, and Tailwind CSS v4.
- **Cross-Platform System Tray** (`systray2`) on Linux (Wayland/X11), Windows (10/11 `.ico` + `windowsHide`), and macOS with **Open Dashboard** and **Quit** menu actions, plus `--no-tray`.
- **1-Hop Seed Pivoting (OSINT):** CRT.sh Certificate Transparency scraper, URLScan.io Search API v1 (no key required; optional key in Settings), HTML/Redirect/AMP outbound link extractor, and 1-click row pivoting.
- **Bulk Import & PSL Normalizer:** `tldts` eTLD+1 normalization with `allowPrivateDomains: true` and strict `UNIQUE(normalized_domain)` deduplication.
- **Layered Auto-Validator & Scorer:** Parallel HTTP checks, parking page detection, 3-layer TrustPositif/ISP block detection (HTTP signature + configurable ID filter DNS + 1-click TrustPositif blocklist sync), safe `cf_challenge` manual tagging, and weighted 0–100 content scoring.
- **Multi-language Workbench (`EN / ID / ES / JA`)** with Calm Teal brand identity, Light/Dark themes, keyboard triage shortcuts, Detail Inspector Drawer, collapsible Job History (SSE), and TXT/CSV export.
- **Graceful Daemon Re-attach:** Re-running `urlscanner` while a daemon is active opens the **Choose Interface** menu cleanly without `EADDRINUSE` crashes.
- **GitHub Actions CI & Automated Release Workflows** across Linux, Windows, and macOS.

### Fixed
- Avoided leading wildcard queries on URLScan.io when no API key is configured (`HTTP 403` fix) and unified backend job logs in English.

## [0.1.0] - 2026-11-26

### Added
- Initial preview release published to npm.
