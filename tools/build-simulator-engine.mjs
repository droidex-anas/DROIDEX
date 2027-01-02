// Bundles the simulator engine with the parts of serve-sim it uses, and puts
// serve-sim's native library beside it, where that looks for it, and the helper
// through which a folding iPhone takes its buttons. Its camera and its drawing
// of a folding iPhone are left out: DROIDEX does not use them.
import { cpSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const serveSim = join(root, 'node_modules/serve-sim');
const outdir = join(root, 'electron/dist/simulator-engine');
const esbuild = createRequire(join(root, 'sidecar/package.json'))('esbuild');

if (process.platform !== 'darwin') {
  console.log('Skipped the simulator engine: it needs a Mac.');
  process.exit(0);
}

rmSync(outdir, { recursive: true, force: true });
await esbuild.build({
  entryPoints: [join(root, 'electron/simulator/engine.mjs')],
  outfile: join(outdir, 'engine.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  // Its package names only the server as an entry, and DROIDEX runs no server.
  alias: { 'serve-sim': serveSim },
});
for (const file of ['native/serve-sim-native.node', 'simduo/serve-sim-duo-hid'])
  cpSync(join(serveSim, 'dist', file), join(outdir, file));
