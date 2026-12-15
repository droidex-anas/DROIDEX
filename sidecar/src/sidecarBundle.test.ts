import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { build } from 'esbuild';

const SIDECAR_TSCONFIG = fileURLToPath(new URL('../tsconfig.json', import.meta.url));

// Only the compiler worker's build defines the __filename the TypeScript
// compiler reads as it loads. Bundled into the main sidecar, the compiler
// throws at load and the sidecar exits before it starts.
test('the main sidecar bundle never loads the TypeScript compiler', async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('./index.ts', import.meta.url))],
    bundle: true,
    splitting: true,
    tsconfig: SIDECAR_TSCONFIG,
    platform: 'node',
    format: 'esm',
    outdir: 'dist',
    write: false,
    metafile: true,
    logLevel: 'silent',
  });
  const compiler = Object.keys(result.metafile.inputs).filter((path) =>
    path.includes('node_modules/typescript/'),
  );
  assert.deepEqual(compiler, [], 'Only the compiler worker may import typescript.');
});

// Shared Canvas modules are code-split into dist/chunks/ because SessionManager
// dynamically imports canvasMcpServer. Relative lookups for dist/compilerWorker.mjs
// and dist/presets/droidex/ must still resolve from dist/, not dist/chunks/.
test('code-split sidecar chunks resolve compilerWorker.mjs and bundled kit captures from dist/', async () => {
  const { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');

  const distDir = mkdtempSync(join(tmpdir(), 'droidex-sidecar-split-'));
  const banner = {
    js: "import{createRequire as __cr}from'module';const require=__cr(import.meta.url);",
  };
  try {
    await Promise.all([
      build({
        entryPoints: [fileURLToPath(new URL('./index.ts', import.meta.url))],
        bundle: true,
        splitting: true,
        tsconfig: SIDECAR_TSCONFIG,
        platform: 'node',
        format: 'esm',
        banner,
        outdir: distDir,
        entryNames: 'sidecar',
        chunkNames: 'chunks/[name]-[hash]',
        outExtension: { '.js': '.mjs' },
        logLevel: 'silent',
      }),
      build({
        entryPoints: [fileURLToPath(new URL('./canvas/compilerWorker.ts', import.meta.url))],
        bundle: true,
        tsconfig: SIDECAR_TSCONFIG,
        define: { __filename: 'import.meta.filename' },
        platform: 'node',
        format: 'esm',
        banner,
        outfile: join(distDir, 'compilerWorker.mjs'),
        logLevel: 'silent',
      }),
    ]);
    cpSync(
      fileURLToPath(new URL('./canvas/presets/droidex', import.meta.url)),
      join(distDir, 'presets', 'droidex'),
      { recursive: true },
    );

    const chunksDir = join(distDir, 'chunks');
    const chunkFiles = readdirSync(chunksDir).filter((file) => file.endsWith('.mjs'));
    const loadedChunks = new Map<string, Record<string, unknown>>();
    const findChunkExport = async <Fn extends (...args: never[]) => unknown>(
      marker: string,
      exportName: string,
    ): Promise<Fn | undefined> => {
      for (const file of chunkFiles) {
        if (!readFileSync(join(chunksDir, file), 'utf8').includes(marker)) continue;
        let mod = loadedChunks.get(file);
        if (!mod) {
          mod = (await import(pathToFileURL(join(chunksDir, file)).href)) as Record<
            string,
            unknown
          >;
          loadedChunks.set(file, mod);
        }
        const match = Object.values(mod).find(
          (value): value is Fn => typeof value === 'function' && value.name === exportName,
        );
        if (match) return match;
      }
      return undefined;
    };

    const readModules = await findChunkExport<
      (
        sources: string[],
      ) => Promise<Array<{ exports: Array<{ name: string; isDefault: boolean }> }>>
    >('compilerWorker.mjs', 'readModules');
    assert.ok(readModules, 'Expected a dist/chunks/ module to export readModules.');
    const modules = await readModules(['export const answer = 42;']);
    assert.deepEqual(modules[0]?.exports, [{ name: 'answer', isDefault: false }]);

    const bundledKitCapture = await findChunkExport<
      (
        ref: { id: string; version: number; mode: 'dark' | 'light' },
        item: string,
      ) => Promise<Buffer | null>
    >('bundledKitCapture', 'bundledKitCapture');
    assert.ok(bundledKitCapture, 'Expected a dist/chunks/ module to export bundledKitCapture.');
    const cover = await bundledKitCapture({ id: 'droidex', version: 1, mode: 'dark' }, 'cover');
    assert.ok(
      cover && cover.length > 0,
      'Expected bundled dark cover PNG to load from dist/presets/droidex/.',
    );
  } finally {
    rmSync(distDir, { recursive: true, force: true });
  }
});
