import { readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { defineConfig, type Connect, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Sends the card data (public/data/*.json, about 40 MB) compressed when testing on this computer or a phone on the
 * same Wi-Fi, as GitHub Pages does on the live site. Vite's own servers send it uncompressed, which takes a phone
 * minutes. Each file is compressed once and kept until it changes.
 */
function compressData(): Plugin {
  const cache = new Map<string, { mtime: number; body: Buffer }>();
  const serve: Connect.NextHandleFunction = (req, res, next) => {
    const path = (req.url ?? '').split('?')[0];
    const m = path.match(/\/data\/([a-z]+\.json)$/);
    if (!m || !/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) return next();
    const file = `public/data/${m[1]}`;
    let mtime: number;
    try {
      mtime = statSync(file).mtimeMs;
    } catch {
      return next();
    }
    let hit = cache.get(file);
    if (!hit || hit.mtime !== mtime) {
      hit = { mtime, body: gzipSync(readFileSync(file), { level: 6 }) };
      cache.set(file, hit);
    }
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Cache-Control', 'no-cache');
    res.end(hit.body);
  };
  return {
    name: 'compress-data',
    configureServer: (server) => void server.middlewares.use(serve),
    configurePreviewServer: (server) => void server.middlewares.use(serve),
  };
}

export default defineConfig({
  plugins: [react(), compressData()],
  base: './',
  // .cache holds 13,000+ card script files (and their git history) and public/data their 40 MB pack: watching them for
  // changes keeps the dev server busy for minutes and slows every page load.
  server: { port: 5190, strictPort: true, watch: { ignored: ['**/.cache/**', '**/public/data/**', '**/dist/**'] } },
  preview: { port: 5190, strictPort: true },
  // The engine comes in two builds, loaded only when needed. Code they share goes in a file of its own: left in the
  // worker's file, the engine imports it back from there, and Safari (every iPhone browser) then runs a second, empty copy
  // of the worker that takes over its messages, so the duel hangs on "Resolving…" after your first move.
  worker: {
    format: 'es',
    rollupOptions: {
      output: { manualChunks: (id) => (/[\/]node_modules[\/]/.test(id) && !/ocgcore\.(jspi|sync)/.test(id) ? 'engine-shared' : undefined) },
    },
  },
  // The engine loads its WebAssembly file itself; keep Vite from pre-bundling it away from that file.
  optimizeDeps: { exclude: ['ocgcore-wasm'] },
});
