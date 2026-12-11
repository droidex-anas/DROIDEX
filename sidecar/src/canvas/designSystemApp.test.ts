import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { startBridgeServer } from '../bridgeServer.js';
import { kitPrimitives } from './designSystemBrief.js';
import { kitGuidance } from './designSystemDocument.js';
import { readDesignSystem } from './designSystems.js';
import { readKitCatalog } from './kitCatalog.js';

test('a new app carries its kit version, rules naming the primitives, and a starter that builds', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'design-system-app-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const destination = join(root, 'Acme Studio');
  await mkdir(destination);
  const bridge = startBridgeServer({
    requestedPort: 0,
    token: 'renderer-token',
    canvasExportToken: 'host-token',
    onCommand: async () => undefined,
  });
  t.after(() => bridge.close());
  await bridge.ready;
  const ref = { id: 'droidex', version: 1, mode: 'dark' } as const;
  const post = (token: string) =>
    fetch(`http://127.0.0.1:${String(bridge.port)}/canvas/design-system-app`, {
      method: 'POST',
      headers: { 'x-canvas-export-token': token },
      body: JSON.stringify({ ref, destinationDirectory: destination }),
    });

  assert.equal((await post('renderer-token')).status, 404);
  const created = await post('host-token');
  assert.equal(created.status, 200);

  const kit = await readDesignSystem(ref);
  const read = async (path: string) => readFile(join(destination, path), 'utf8');
  assert.deepEqual(JSON.parse(await read('design-system.json')), {
    id: 'droidex',
    version: 1,
    name: kit.name,
    mode: 'dark',
  });
  // build.mjs resolves @droidex/design-system to the kit's own entry.
  assert.equal(await read('design-system/index.tsx'), kit.files['index.tsx']);
  assert.equal(await read('DESIGN.md'), kitGuidance(kit.name, kit.sections));
  assert.ok(!(await readdir(join(destination, 'canvas-export'))).includes('guidance.md'));
  const rules = await read('AGENTS.md');
  const catalog = readKitCatalog(kit.files);
  assert.ok('catalog' in catalog && catalog.catalog.length > 0);
  const components = kitPrimitives(kit).filter((name) => /^[A-Z]/.test(name));
  for (const name of components) assert.ok(rules.includes(`\`${name}\``), name);
  assert.ok(!rules.includes('`iconNames`'));
  for (const { name } of catalog.catalog) assert.ok(rules.includes(`“${name}”`), name);
  assert.equal((JSON.parse(await read('package.json')) as { name: string }).name, 'acme-studio');
  assert.match(await read('src/main.tsx'), /^export default function App\(\)/m);

  const sidecarModules = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'node_modules');
  await symlink(sidecarModules, join(destination, 'node_modules'), 'dir');
  const build = spawn(process.execPath, ['build.mjs'], { cwd: destination, stdio: 'pipe' });
  let errors = '';
  build.stderr.on('data', (chunk: Buffer) => (errors += chunk.toString()));
  const code = await new Promise((resolve) => build.on('exit', resolve));
  assert.equal(code, 0, errors);
  assert.match(await read('dist/app.js'), /Acme Studio/);
  assert.match(await read('dist/index.html'), /data-mode="dark"/);
  assert.ok((await read('dist/style.css')).includes(String.raw`.p-\[var\(--ds-space-6\)\]`));
});
