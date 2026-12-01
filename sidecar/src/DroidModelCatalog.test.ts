import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { DroidModelCatalog } from './DroidModelCatalog.js';
import type { ModelInfo } from '@droidex/protocol';

function pinHome(t: TestContext): string {
  const home = mkdtempSync(join(tmpdir(), 'droid-model-catalog-'));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  });
  return home;
}

function writeFakeDroid(home: string, helpPath: string): string {
  const droidPath = join(home, 'droid');
  writeFileSync(droidPath, `#!/bin/sh\ncat "${helpPath}"\n`);
  chmodSync(droidPath, 0o700);
  return droidPath;
}

function writeHelp(path: string, customId: string): void {
  writeFileSync(
    path,
    `Available Models:\n  base-a  Base A (default)\n\nCustom Models:\n  ${customId}  Custom model\n`,
  );
}

const ids = (models: readonly ModelInfo[]): string[] => models.map((model) => model.id);

test('sessions own account rows while CLI help owns custom rows', async (t) => {
  const home = pinHome(t);
  const helpPath = join(home, 'help.txt');
  writeHelp(helpPath, 'custom:old');
  const catalog = new DroidModelCatalog(() => writeFakeDroid(home, helpPath));

  assert.equal(
    catalog.adoptSession([
      { id: 'base-a', displayName: 'Base A' },
      { id: 'custom:stale', displayName: 'Stale custom' },
    ]),
    true,
  );
  assert.deepEqual(ids(catalog.known()), ['base-a']);

  const first = await catalog.readHelp();
  assert.equal(first.changed, true);
  assert.deepEqual(ids(first.models), ['base-a', 'custom:old']);
  assert.equal(first.models.find((model) => model.id === 'base-a')?.isDefault, true);

  writeHelp(helpPath, 'custom:new');
  const second = await catalog.readHelp();
  assert.equal(second.changed, true);
  assert.deepEqual(ids(second.models), ['base-a', 'custom:new']);

  catalog.adoptSession([
    { id: 'base-a', displayName: 'Base A' },
    { id: 'custom:old', displayName: 'Old custom' },
  ]);
  assert.deepEqual(
    ids(catalog.known()),
    ['base-a', 'custom:new'],
    'an older session can neither hide nor resurrect a custom model',
  );
});

test('cache persists help and session lanes separately and rejects the old format', async (t) => {
  const home = pinHome(t);
  const helpPath = join(home, 'help.txt');
  writeHelp(helpPath, 'custom:one');
  const droidPath = writeFakeDroid(home, helpPath);
  const catalog = new DroidModelCatalog(() => droidPath);
  await catalog.readHelp();
  catalog.adoptSession([
    { id: 'auto', displayName: 'Auto' },
    { id: 'custom:session', displayName: 'Session custom' },
  ]);

  const cachePath = join(home, '.factory', 'droidex', 'model-catalog.json');
  const cached = JSON.parse(readFileSync(cachePath, 'utf8')) as {
    version: number;
    helpModels: { id: string }[];
    sessionModels: { id: string }[];
  };
  assert.equal(cached.version, 3);
  assert.deepEqual(ids(cached.helpModels as ModelInfo[]), ['base-a', 'custom:one']);
  assert.deepEqual(ids(cached.sessionModels as ModelInfo[]), ['auto']);
  assert.deepEqual(ids(new DroidModelCatalog(() => droidPath).known()), ['auto', 'custom:one']);

  writeFileSync(
    cachePath,
    JSON.stringify({
      version: 2,
      droidPath,
      source: 'session',
      models: [{ id: 'stale', displayName: 'Stale', isCustom: false }],
    }),
  );
  assert.deepEqual(new DroidModelCatalog(() => droidPath).known(), []);
});

test('invalidation keeps account rows visible while requiring their replacement', async (t) => {
  const home = pinHome(t);
  const helpPath = join(home, 'help.txt');
  writeHelp(helpPath, 'custom:one');
  const catalog = new DroidModelCatalog(() => writeFakeDroid(home, helpPath));
  await catalog.readHelp();
  catalog.adoptSession([{ id: 'auto', displayName: 'Auto' }]);

  assert.equal(catalog.needsSessionCatalog(), false);
  catalog.invalidate();
  assert.equal(catalog.needsSessionCatalog(), true);
  assert.deepEqual(ids(catalog.known()), ['auto', 'custom:one']);
  await catalog.readHelp();

  const reloaded = new DroidModelCatalog(() => writeFakeDroid(home, helpPath));
  assert.equal(
    reloaded.needsSessionCatalog(),
    true,
    'invalidation survives a help write and a restart',
  );
  assert.deepEqual(ids(reloaded.known()), ['auto', 'custom:one']);

  assert.equal(reloaded.adoptSession([{ id: 'auto', displayName: 'Auto' }]), false);
  assert.equal(reloaded.needsSessionCatalog(), true, 'a pre-change session cannot clear it');
  reloaded.adoptSession([{ id: 'auto', displayName: 'Auto' }], { clearInvalidation: true });
  assert.equal(reloaded.needsSessionCatalog(), false);
  assert.equal(
    new DroidModelCatalog(() => writeFakeDroid(home, helpPath)).needsSessionCatalog(),
    false,
  );
});
