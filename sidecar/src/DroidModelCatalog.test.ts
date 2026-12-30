import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { DroidModelCatalog } from './DroidModelCatalog.js';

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
  catalog.adoptAccount([row]);
  const off = { ...row, disabled: true, disabledReason: 'Organization policy' };
  assert.equal(catalog.adoptAccount([off]), true);
  const reloaded = new DroidModelCatalog(() => writeFakeDroid(home, helpPath));
  assert.equal(reloaded.known()[0]?.unavailableReason, 'Organization policy');
});
