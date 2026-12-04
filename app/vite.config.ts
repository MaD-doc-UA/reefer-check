import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';

/** Writes the build hash and the hashed file list into dist/sw.js, so the service worker caches them all on install. */
function swPrecache(): Plugin {
  let outDir = 'dist';
  return {
    name: 'sw-precache',
    apply: 'build',
    configResolved(c) { outDir = c.build.outDir; },
    writeBundle(_opts, bundle) {
      const files = Object.keys(bundle).filter(f => f.startsWith('assets/')).sort();
      const build = createHash('sha256').update(files.join('|')).digest('hex').slice(0, 10);
      const p = join(outDir, 'sw.js');
      const src = readFileSync(p, 'utf8');
      if (!src.includes('__BUILD__') || !src.includes('/*__ASSETS__*/')) throw new Error('sw.js markers not found');
      writeFileSync(p, src.replace('__BUILD__', build).replace('/*__ASSETS__*/', files.map(f => JSON.stringify('./' + f)).join(', ')));
    },
  };
}

// base './' so the build works from any sub-path (e.g. GitHub Pages /repo/)
export default defineConfig({
  base: './',
  plugins: [preact(), swPrecache()],
  server: { host: true, watch: { ignored: ['**/localtest/**', '**/.local/**'] } },
});
