import assert from 'node:assert/strict';
import test from 'node:test';
import { TemporaryWorktreeCleanup } from './TemporaryWorktreeCleanup.js';

for (const end of ['cancel', 'expire', 'shutdown'] as const) {
  test(`${end} fences hung Git safety checks and their late completion`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    let finish!: () => void;
    const checking = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let removed = false;
    let released = false;
    const cleanup = new TemporaryWorktreeCleanup({
      reserve: () => ({
        commit() {},
        release() {
          released = true;
        },
      }),
      remove: async (_root, _path, commit) => {
        await checking;
        commit();
        removed = true;
        return { ok: true };
      },
    });
    const result = cleanup.remove('request', '/repo/wt', '/repo', 1000);
    if (end === 'cancel') cleanup.cancel('request');
    if (end === 'expire') t.mock.timers.tick(1001);
    if (end === 'shutdown') await cleanup.stop();
    assert.equal((await result).status, 'skipped');
    assert.equal(released, true);
    finish();
    await checking;
    assert.equal(removed, false);
  });
}

test('expiry during final Git checks fences deletion; committed Git keeps ownership until exit', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  for (const committed of [false, true]) {
    let finish!: () => void;
    const checked = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let commit!: () => void;
    let released = false;
    let deleted = false;
    const cleanup = new TemporaryWorktreeCleanup({
      reserve: () => ({
        commit() {},
        release() {
          released = true;
        },
      }),
      remove: async (_root, _path, fence) => {
        commit = fence;
        if (committed) fence();
        await checked;
        if (!committed) fence();
        deleted = true;
        return { ok: true };
      },
    });
    const result = cleanup.remove('request', '/repo/wt', '/repo', 1000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(typeof commit, 'function');
    t.mock.timers.tick(1001);
    cleanup.cancel('request');
    let stopped = false;
    const stopping = cleanup.stop().then(() => {
      stopped = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(stopped, !committed);
    assert.equal(released, !committed);
    finish();
    assert.equal((await result).status, committed ? 'removed' : 'skipped');
    assert.equal(deleted, committed);
    assert.equal(released, true);
    await stopping;
  }
});

test('the final fence rejects an elapsed deadline even before its timer callback runs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  let finish!: () => void;
  const checking = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let deleted = false;
  const cleanup = new TemporaryWorktreeCleanup({
    reserve: () => ({ commit() {}, release() {} }),
    remove: async (_root, _path, commit) => {
      await checking;
      commit();
      deleted = true;
      return { ok: true };
    },
  });
  const result = cleanup.remove('request', '/repo/wt', '/repo', 1000);
  t.mock.timers.setTime(2001);
  finish();
  assert.equal((await result).status, 'skipped');
  assert.equal(deleted, false);
});

test('supervision straddles orphan risk from reservation to settlement', async () => {
  const events: string[] = [];
  const cleanup = new TemporaryWorktreeCleanup({
    reserve: () => ({
      commit() {},
      release() {},
    }),
    remove: async () => ({ ok: true }),
    notifyStarted: (cwd, root) => events.push(`started:${cwd}:${root}`),
    notifySettled: (cwd) => events.push(`settled:${cwd}`),
  });
  assert.equal((await cleanup.remove('one', '/repo/wt', '/repo', 1000)).status, 'removed');
  assert.deepEqual(events, ['started:/repo/wt:/repo', 'settled:/repo/wt']);
  // A refused reservation never reports: no Git risk ever existed for it.
  const refused = new TemporaryWorktreeCleanup({
    reserve: () => undefined,
    remove: async () => ({ ok: true }),
    notifyStarted: (cwd) => events.push(`refused-started:${cwd}`),
    notifySettled: (cwd) => events.push(`refused-settled:${cwd}`),
  });
  assert.equal((await refused.remove('two', '/repo/wt', '/repo', 1000)).status, 'skipped');
  assert.equal(events.length, 2);
});
