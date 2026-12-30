import crypto from 'node:crypto';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { PWA_PUBLIC_SHELL_ASSETS, renderServiceWorkerSource } from './src/domain/pwa-sw.ts';

function curtainCallPwaSwPlugin(): Plugin {
  return {
    name: 'curtaincall-pwa-sw',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const hash = crypto.createHash('sha256');
      const bundleUrls: string[] = [];

      const entries = Object.values(bundle).sort((a, b) => a.fileName.localeCompare(b.fileName));
      for (const item of entries) {
        if (item.fileName.endsWith('.map')) continue;
        hash.update(item.fileName);
        if (item.type === 'chunk') {
          hash.update(item.code);
        } else {
          hash.update(typeof item.source === 'string' ? item.source : Buffer.from(item.source));
        }

        if (item.fileName !== 'index.html' && item.fileName !== 'sw.js') {
          bundleUrls.push(`/${item.fileName}`);
        }
      }

      const version = hash.digest('hex').slice(0, 12);
      const htmlAsset = bundle['index.html'];
      if (htmlAsset && htmlAsset.type === 'asset' && typeof htmlAsset.source === 'string') {
        htmlAsset.source = htmlAsset.source.replace(
          '</head>',
          `    <meta name="app-version" content="${version}" />\n  </head>`,
        );
      }

      const source = renderServiceWorkerSource({
        version,
        precacheUrls: [...bundleUrls, ...PWA_PUBLIC_SHELL_ASSETS],
      });

      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source,
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), curtainCallPwaSwPlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/health': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
});
