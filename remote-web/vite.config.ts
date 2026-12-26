import { defineConfig, type Connect, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import autoprefixer from 'autoprefixer';
import tailwindcss from 'tailwindcss';
import { copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import desktopTailwind from '../tailwind.config.js';

const BASE = '/__droidex_remote/';

function shipNotice(): Plugin {
  return {
    name: 'droidex-ship-notice',
    apply: 'build',
    writeBundle() {
      copyFileSync(
        fileURLToPath(new URL('../NOTICE', import.meta.url)),
        fileURLToPath(new URL('./dist/NOTICE', import.meta.url)),
      );
    },
  };
}

const APP_FILES = /["'`]__DROIDEX_APP_FILES__["'`]/;

// The renderer reads the laptop's settings as it starts, so it can only be
// imported once connected. This gives remoteEntry the files behind that import,
// to download them while the connection is still being made.
function listAppFiles(): Plugin {
  return {
    name: 'droidex-app-files',
    apply: 'build',
    generateBundle(_, bundle) {
      const chunks = Object.values(bundle).filter((file) => file.type === 'chunk');
      const app = chunks.find((chunk) => chunk.moduleIds.some((id) => id.endsWith('/src/App.tsx')));
      const holder = chunks.find((chunk) => APP_FILES.test(chunk.code));
      if (!app || !holder) this.error('The app or its preloader is missing from the build.');
      const files = new Set([app.fileName]);
      for (const name of files) {
        const chunk = bundle[name];
        if (chunk?.type === 'chunk') for (const file of chunk.imports) files.add(file);
      }
      holder.code = holder.code.replace(
        APP_FILES,
        JSON.stringify([...files].map((file) => BASE + file)),
      );
    },
  };
}

// Mirrors vercel.json on this machine: every top-level route is the app, and the
// worker under BASE may control the whole origin.
function productionRoutes(): Plugin {
  const route: Connect.NextHandleFunction = (request, response, next) => {
    const url = request.url ?? '/';
    if (url.startsWith(`${BASE}sw.js`)) response.setHeader('Service-Worker-Allowed', '/');
    else if (!url.startsWith(BASE)) request.url = BASE;
    next();
  };
  return {
    name: 'droidex-production-routes',
    configureServer(server) {
      server.middlewares.use(route);
    },
    configurePreviewServer(server) {
      server.middlewares.use(route);
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: BASE,
  cacheDir: fileURLToPath(new URL('../node_modules/.vite-remote', import.meta.url)),
  plugins: [react(), listAppFiles(), productionRoutes(), shipNotice()],
  // The browser bundle also carries the pairing screens, whose classes must
  // stay out of the desktop renderer's CSS budget.
  css: {
    postcss: {
      plugins: [
        tailwindcss({
          ...desktopTailwind,
          content: [...desktopTailwind.content, './remote-web/src/**/*.{ts,tsx}'],
        }),
        autoprefixer(),
      ],
    },
  },
  resolve: {
    alias: [
      {
        find: /^@droidex\/protocol$/,
        replacement: fileURLToPath(new URL('../packages/protocol/src/index.ts', import.meta.url)),
      },
      {
        find: /^@droidex\/protocol\/wire$/,
        replacement: fileURLToPath(new URL('../packages/protocol/src/wire.ts', import.meta.url)),
      },
      {
        find: /^@droidex\/icons$/,
        replacement: fileURLToPath(new URL('../packages/icons/src/index.ts', import.meta.url)),
      },
    ],
  },
  server: { port: 1421, strictPort: true },
  // A phone reaches the preview through an HTTPS tunnel, whose name is the user's.
  preview: { port: 1421, strictPort: true, allowedHosts: true },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    assetsInlineLimit: (filePath) => (filePath.endsWith('.woff2') ? false : undefined),
  },
});
