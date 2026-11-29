import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { registerTerminalAdmission } from './terminalAdmission.js';
import { createHarness } from './testing/sessionLifecycleHarness.js';

function fixture() {
  const { lifecycle } = createHarness();
  const replies: unknown[] = [];
  const channel = Object.assign(new EventEmitter(), {
    connected: true,
    send(message: unknown) {
      replies.push(message);
      return true;
    },
  });
  registerTerminalAdmission((cwd) => lifecycle.acquireTerminalAdmission(cwd), channel);
  const acquire = (id: string, cwd = '/repo/wt/nested') => {
    channel.emit('message', { type: 'terminal.acquire', id, cwd });
    return replies.at(-1);
  };
  const release = (id: string) => channel.emit('message', { type: 'terminal.release', id });
  return { lifecycle, channel, acquire, release };
}

test('terminal IPC admission cancels checking cleanup and holds until every spawn releases', () => {
  const h = fixture();
  let cancelled = false;
  const checking = h.lifecycle.reserveWorktreeRemoval('/repo/wt', () => {
    cancelled = true;
  });
  assert.ok(checking);
  assert.deepEqual(h.acquire('one'), { type: 'terminal.admitted', id: 'one', ok: true });
  assert.equal(cancelled, true);
  assert.throws(() => checking.commit(), /cancelled/);
  h.acquire('two');
  assert.equal(
    h.lifecycle.reserveWorktreeRemoval('/repo/wt', () => {}),
    undefined,
  );
  const unrelated = h.lifecycle.reserveWorktreeRemoval('/other', () => {});
  assert.ok(unrelated);
  unrelated.release();
  h.release('one');
  h.release('one');
  assert.equal(
    h.lifecycle.reserveWorktreeRemoval('/repo/wt', () => {}),
    undefined,
  );
  h.release('two');
  const removal = h.lifecycle.reserveWorktreeRemoval('/repo/wt', () => {});
  assert.ok(removal);
  removal.release();
});

test('committed cleanup refuses terminal admission until removal settles', () => {
  const h = fixture();
  const removal = h.lifecycle.reserveWorktreeRemoval('/repo/wt', () => {});
  assert.ok(removal);
  removal.commit();
  assert.deepEqual(h.acquire('refused'), { type: 'terminal.admitted', id: 'refused', ok: false });
  assert.deepEqual(h.acquire('other', '/other'), {
    type: 'terminal.admitted',
    id: 'other',
    ok: true,
  });
  removal.release();
  assert.deepEqual(h.acquire('after'), { type: 'terminal.admitted', id: 'after', ok: true });
  h.channel.emit('disconnect');
  assert.ok(h.lifecycle.reserveWorktreeRemoval('/repo/wt', () => {}));
});
