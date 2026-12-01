import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

function precacheRelease(outDir: string) {
  const shell = readFileSync(resolve(outDir, 'index.html'));
  const assets = [
    '/manifest.webmanifest',
    ...['assets', 'icons'].flatMap((dir) =>
      readdirSync(resolve(outDir, dir)).sort().map((name) => `/${dir}/${name}`)),
  ];
  const digest = createHash('sha256').update(shell);
  const integrity: Record<string, string> = {};
  const sri = (data: Buffer) => 'sha256-' + createHash('sha256').update(data).digest('base64');
  for (const asset of assets) {
    const data = readFileSync(resolve(outDir, '.' + asset));
    digest.update(asset).update(data);
    integrity[asset] = sri(data);
  }
  const offlinePath = '/offline-' + digest.digest('hex').slice(0, 20) + '.html';
  integrity[offlinePath] = sri(shell);
  writeFileSync(resolve(outDir, '.' + offlinePath), shell);
  const swPath = resolve(outDir, 'sw.js');
  const worker = readFileSync(swPath, 'utf8')
    .replace("const OFFLINE_DOCUMENT = '/index.html';", `const OFFLINE_DOCUMENT = ${JSON.stringify(offlinePath)};`)
    .replace('const BUILD_INTEGRITY = {};', `const BUILD_INTEGRITY = ${JSON.stringify(integrity)};`);
  writeFileSync(swPath, worker);
}

export default defineConfig({
  root: resolve(__dirname),
  base: '/',
  plugins: [{
    name: 'usagebox-offline-release',
    apply: 'build',
    writeBundle(options) {
      if (!options.dir) throw new Error('Missing build directory for offline release');
      precacheRelease(options.dir);
    },
  }],
  publicDir: 'public',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    cssMinify: true,
    assetsInlineLimit: 2048,
    rollupOptions: {
      output: {
        entryFileNames: 'assets/app-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8787',
    },
  },
});
