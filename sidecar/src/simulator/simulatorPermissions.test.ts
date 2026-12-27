import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SimulatorPermissions } from './simulatorPermissions.js';

async function setUp(t: { after: (clean: () => Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), 'simulator-permissions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  await mkdir(project);
  const file = join(root, 'simulator-folders.json');
  return { root, project, file, permissions: new SimulatorPermissions(file) };
}

test('high and full access use the simulator without asking', async (t) => {
  const { project, permissions } = await setUp(t);
  for (const autonomy of ['high', 'bypass'] as const)
    for (const action of ['run', 'tap', 'read'])
      assert.equal(permissions.mayUse(autonomy, 'auto', action, project), true);
});

test('below that a folder is asked about once, until it is taken back', async (t) => {
  const { root, project, file, permissions } = await setUp(t);
  const mayTap = (from = permissions, folder: string | null = project) =>
    from.mayUse('medium', 'auto', 'tap', folder);
  assert.equal(mayTap(), false);

  await permissions.allow(project);
  assert.equal(mayTap(), true);
  assert.equal(mayTap(new SimulatorPermissions(file)), true);
  assert.equal(mayTap(permissions, root), false);
  assert.equal(mayTap(permissions, null), false);

  const link = join(root, 'link');
  await symlink(project, link);
  assert.equal(mayTap(permissions, link), true);

  const [listed] = permissions.list();
  await permissions.remove(listed);
  assert.equal(mayTap(), false);
  assert.equal(mayTap(new SimulatorPermissions(file)), false);
});

test('spec mode only looks, whatever the access and the folder allow', async (t) => {
  const { project, permissions } = await setUp(t);
  await permissions.allow(project);
  for (const autonomy of ['off', 'bypass'] as const) {
    for (const action of ['devices', 'read', 'screenshot'])
      assert.equal(permissions.mayUse(autonomy, 'spec', action, null), true);
    for (const action of ['run', 'attach', 'tap', 'open_url'])
      assert.equal(permissions.mayUse(autonomy, 'spec', action, project), false);
  }
});
