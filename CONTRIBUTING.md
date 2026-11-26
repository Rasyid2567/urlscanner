# Contributing to URLScanner

Thank you for considering contributing to **URLScanner**!

## Prerequisites

- **Node.js >= 22.5.0** (uses built-in `node:sqlite`, zero native build tools required)
- **npm**

## Local Setup

```bash
git clone https://github.com/Rasyid2567/urlscanner.git
cd urlscanner
npm install
npm run dev
```

`npm run dev` runs the TypeScript CLI/API server (`:3847`) and Vite React dev server (`:5173`) concurrently.

## Verification Checklist

Before opening a Pull Request, please run:

```bash
npm run typecheck
npm test
npm run build
```

All TypeScript checks, Vitest tests, and production builds (`dist/cli.js` + `dist/web/`) must pass cleanly.

## Scope & Ethics

- Keep all HTTP checks, OSINT pivoting, and blocklist validation strictly passive/standard without attempting to bypass CAPTCHAs, WAF challenges, or anti-bot protections.
- Pages returning Cloudflare/anti-bot challenges should remain tagged as `cf_challenge` (*Manual Check (CF)*) for human review.
- Keep `node:sqlite` as the embedded database without introducing `node-gyp` native dependencies so `npx @rasyid2567/urlscanner` stays zero-setup across Linux, Windows, and macOS.
