import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { visualizer } from 'rollup-plugin-visualizer';
import { fileURLToPath } from 'node:url';

// Backport read-excel-file #124 until the lockfile reaches 9.3.9. Without
// shared strings, inline-only workbooks otherwise return a non-Promise.
function inlineWorkbookStrings(): Plugin {
  return {
    name: 'read-excel-file-inline-strings',
    transform(code, id) {
      if (id.split('?')[0].endsWith('/read-excel-file/modules/xlsx/parseSpreadsheetContents.js')) {
        return code.replace('fallback: []', 'fallback: Promise.resolve([])');
      }
    },
  };
}

export default defineConfig(async () => ({
  optimizeDeps: { exclude: ['read-excel-file'] },
  worker: { plugins: () => [inlineWorkbookStrings()] },
  plugins: [
    react(),
    inlineWorkbookStrings(),
    process.env.ANALYZE_BUNDLE === 'true' &&
      visualizer({
        filename: 'reports/bundle-stats.html',
        gzipSize: true,
        brotliSize: true,
      }),
  ],
  // Relative asset paths so the packaged Electron app can load dist/index.html
  // from file:// without resolving /assets against the filesystem root.
  base: './',
  resolve: {
    alias: [
      {
        find: /^@droidex\/protocol$/,
        replacement: fileURLToPath(new URL('./packages/protocol/src/index.ts', import.meta.url)),
      },
      {
        find: /^@droidex\/protocol\/wire$/,
        replacement: fileURLToPath(new URL('./packages/protocol/src/wire.ts', import.meta.url)),
      },
      {
        find: /^@droidex\/icons$/,
        replacement: fileURLToPath(new URL('./packages/icons/src/index.ts', import.meta.url)),
      },
    ],
  },
  clearScreen: false,
  build: {
    rollupOptions: { input: ['index.html', 'menu-bar.html'] },
    assetsInlineLimit: (filePath) =>
      /\.woff2$|\/cursors\/\w+\.png$/.test(filePath) ? false : undefined,
  },
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/electron/**'],
    },
  },
}));
