# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.1.x` | Yes |

## Security Model

- URLScanner binds to `127.0.0.1` (localhost) by default so the workbench is not exposed to your LAN or public internet unless explicitly overridden with `--host`.
- All scanned domains, job history, custom keywords, and settings are stored locally in `~/.urlscanner/scanner.db` (or the directory specified via `--data-dir`). Zero telemetry or external analytics are collected.
- No remote code execution or browser-automation bypasses are used.

## Reporting a Vulnerability

If you discover a security vulnerability, please report it privately via GitHub Security Advisories:

- <https://github.com/Rasyid2567/urlscanner/security/advisories/new>

Please include reproduction steps, affected version, OS/Node version, and potential impact. We will acknowledge receipt and work on a fix promptly.
