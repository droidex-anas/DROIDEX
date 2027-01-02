// Makes the npm package `droidex` from the built worker and its matching engine, so that a PC can
// start it with `npx droidex`. Publishes nothing.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('../sidecar/node_modules/esbuild');

const OUT = resolve('sidecar/dist/npm');
const SIDECAR = resolve('sidecar');
const { version, license } = JSON.parse(readFileSync('package.json', 'utf8'));

const README = `# DROIDEX worker

Lets the computers you run [DROIDEX](https://github.com/droidex-anas/DROIDEX) on use this PC for
tests, builds, and chats. It needs Node 22.13 or newer and Git.

\`\`\`
npx -y droidex
\`\`\`

It shows a code. Type that on your computer, in DROIDEX → Settings → Connections → Add a PC.

\`npx droidex help\` lists the other commands. Your computers can run anything on this PC as you, so
link only computers that are yours.
`;

const shared = {
  absWorkingDir: SIDECAR,
  bundle: true,
  minify: true,
  metafile: true,
  tsconfig: 'tsconfig.json',
  platform: 'node',
  target: 'node22',
  format: 'esm',
  banner: {
    js: "import{createRequire as __cr}from'module';const require=__cr(import.meta.url);",
  },
};

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const builds = await Promise.all([
  esbuild.build({
    ...shared,
    entryPoints: ['src/worker.ts'],
    alias: { 'zod/v3': 'zod' },
    outfile: join(OUT, 'worker.mjs'),
  }),
  esbuild.build({
    ...shared,
    entryPoints: ['src/index.ts'],
    alias: { 'zod/v3': 'zod', 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
    outfile: join(OUT, 'sidecar.mjs'),
  }),
  esbuild.build({
    ...shared,
    entryPoints: ['src/historyPersistenceWorker.ts'],
    outfile: join(OUT, 'historyPersistenceWorker.mjs'),
  }),
]);

// Collect every bundled npm package from the esbuild metafiles so NOTICE stays exact.
const packages = new Map();
for (const result of builds) {
  for (const input of Object.keys(result.metafile.inputs)) {
    const abs = resolve(SIDECAR, input);
    const marker = '/node_modules/';
    const index = abs.lastIndexOf(marker);
    if (index === -1) continue;
    const rest = abs.slice(index + marker.length);
    const parts = rest.split('/');
    const pkgName = parts[0]?.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
    if (!pkgName) continue;
    const pkgDir = join(abs.slice(0, index + marker.length), pkgName);
    if (!packages.has(pkgDir)) packages.set(pkgDir, pkgName);
  }
}

const LICENSE_FILES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license', 'license.md', 'COPYING'];
const notices = [...packages.entries()]
  .sort(([, a], [, b]) => a.localeCompare(b))
  .map(([dir, name]) => {
    const licenseFile = LICENSE_FILES.map((file) => join(dir, file)).find((file) =>
      existsSync(file),
    );
    if (licenseFile) return `${name}\n\n${readFileSync(licenseFile, 'utf8').trim()}`;
    const pkgJsonPath = join(dir, 'package.json');
    const pkgLicense = existsSync(pkgJsonPath)
      ? (JSON.parse(readFileSync(pkgJsonPath, 'utf8')).license ?? 'Unknown')
      : 'Unknown';
    return `${name}\n\nLicense: ${String(pkgLicense)}`;
  });

copyFileSync('LICENSE', join(OUT, 'LICENSE'));
writeFileSync(
  join(OUT, 'NOTICE'),
  `DROIDEX\nCopyright 2026 Anas (droidex-anas)\n\nThis package contains:\n\n${notices.join('\n\n---\n\n')}\n`,
);
writeFileSync(join(OUT, 'README.md'), README);
const manifest = {
  name: 'droidex',
  version,
  description: 'Lets your computers use this PC through DROIDEX',
  license,
  repository: 'github:droidex-anas/DROIDEX',
  type: 'module',
  bin: { droidex: 'worker.mjs' },
  files: ['worker.mjs', 'sidecar.mjs', 'historyPersistenceWorker.mjs', 'NOTICE'],
  engines: { node: '>=22.13' },
};
writeFileSync(join(OUT, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
