import fs from 'node:fs';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/cli.ts'],
  format: ['esm'],
  target: 'node22',
  outDir: 'dist',
  splitting: false,
  clean: false,
  sourcemap: false,
  dts: false,
  banner: {
    js: '#!/usr/bin/env node',
  },
  external: ['node:sqlite', 'systray2', 'pg-native'],
  esbuildPlugins: [
    {
      name: 'keep-node-sqlite',
      setup(build) {
        build.onResolve({ filter: /^node:sqlite$/ }, () => ({
          path: 'node:sqlite',
          external: true,
        }));
      },
    },
  ],
  onSuccess: async () => {
    const out = fs.readFileSync('dist/cli.js', 'utf8');
    const fixed = out.replace(/from\s+["']sqlite["']/g, 'from "node:sqlite"');
    if (fixed !== out) {
      fs.writeFileSync('dist/cli.js', fixed);
    }
    fs.chmodSync('dist/cli.js', 0o755);
  },
});
