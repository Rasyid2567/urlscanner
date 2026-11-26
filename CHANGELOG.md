# Changelog

All notable changes to **URLScanner** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Cross-platform native System Tray integration (`systray2`) for Linux (Wayland/X11), Windows (10/11 `.ico` + `windowsHide`), and macOS with **Open Dashboard** and **Quit** menu items, plus `--no-tray` flag.
- Original URLScanner Teal SVG brand mark & favicon, removing macOS-style traffic light dots.
- Automatic detection of an already-running URLScanner daemon on the target port to prevent `EADDRINUSE` crashes when re-opening the Choose Interface menu.
- Collapsible Job History rows and wide-screen (`1920x1080`) aligned layout on **Pivot & Import**.

### Fixed
- Avoided leading wildcard queries on URLScan.io when no API key is configured (`HTTP 403` fix) and unified backend job logs in English.

## [0.1.0] - 2026-11-26

### Added
- Zero-setup CLI, Interactive Terminal UI, Background Daemon, and React Web UI (`node:sqlite`, Hono, Vite, Tailwind CSS v4).
- 1-hop Seed Pivoting (CRT.sh, URLScan.io Search API v1, HTML/Redirect/AMP outbound extractor) and Bulk Import with `tldts` PSL normalization.
- Layered Validator (HTTP status, parking detection, 3-layer TrustPositif/ISP block detection, safe `cf_challenge` tagging) and configurable 0-100 keyword scorer.
- Multi-language Web UI (`EN / ID / ES / JA`) with Light/Dark theme, keyboard triage shortcuts, Detail Inspector Drawer, and TXT/CSV export.
