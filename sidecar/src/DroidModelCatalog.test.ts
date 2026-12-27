import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

test('a model the organization turned off keeps its reason across a restart', async (t) => {
  const home = pinHome(t);
  const helpPath = join(home, 'help.txt');
  writeHelp(helpPath, 'custom:one');
  const catalog = new DroidModelCatalog(() => writeFakeDroid(home, helpPath));
  await catalog.readHelp();
  const row = { id: 'base-a', displayName: 'Base A' };
  catalog.adoptSession([row]);
  const off = { ...row, disabled: true, disabledReason: 'Organization policy' };
  assert.equal(catalog.adoptSession([off]), true);
  const reloaded = new DroidModelCatalog(() => writeFakeDroid(home, helpPath));
  assert.equal(reloaded.known()[0]?.unavailableReason, 'Organization policy');
});

const ids = (models: readonly ModelInfo[]): string[] => models.map((model) => model.id);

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
