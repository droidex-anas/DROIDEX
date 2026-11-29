const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createTerminalAdmissionChannel } = require('./terminalAdmission.cjs');

function fixture() {
  const messages = [];
  const child = Object.assign(new EventEmitter(), {
    connected: true,
    send(message, callback) {
      messages.push(message);
      callback();
    },
  });
  let current = true;
  const acquire = createTerminalAdmissionChannel(child, () => current);
  const answer = (ok) => {
    child.emit('message', { type: 'terminal.admitted', id: messages.at(-1).id, ok });
  };
  return {
    child,
    messages,
    acquire,
    answer,
    replace: () => {
      current = false;
    },
  };
}

test('private terminal channel holds admission until explicit release and refuses deletion', async () => {
  const h = fixture();
  const pending = h.acquire('/repo');
  const request = h.messages[0];
  assert.equal(request.cwd, '/repo');
  h.answer(true);
  const admission = await pending;
  admission.requireCurrent();
  assert.equal(h.messages.length, 1);
  admission.release();
  assert.deepEqual(h.messages[1], { type: 'terminal.release', id: request.id });
  const refused = h.acquire('/repo');
  h.answer(false);
  await assert.rejects(refused, /being removed/);
});

test('private terminal channel rejects disconnect and invalidates a replaced sidecar lease', async () => {
  const h = fixture();
  const pending = h.acquire('/repo');
  h.answer(true);
  const admission = await pending;
  h.replace();
  assert.throws(() => admission.requireCurrent(), /sidecar stopped/);
  await assert.rejects(h.acquire('/repo'), /unavailable/);
  const other = fixture();
  const waiting = other.acquire('/repo');
  other.child.connected = false;
  other.child.emit('disconnect');
  await assert.rejects(waiting, /channel closed/);
});

test('request timeout releases an abandoned acquire, but a granted lease never expires', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = fixture();
  const abandoned = h.acquire('/repo');
  const refused = assert.rejects(abandoned, /timed out/);
  const id = h.messages[0].id;
  t.mock.timers.tick(5_000);
  await refused;
  assert.deepEqual(h.messages.at(-1), { type: 'terminal.release', id });
  // Late replies cannot turn an abandoned request into a spawn permission.
  h.child.emit('message', { type: 'terminal.admitted', id, ok: true });
  const pending = h.acquire('/repo');
  h.answer(true);
  const admission = await pending;
  const count = h.messages.length;
  t.mock.timers.tick(60_000);
  admission.requireCurrent();
  assert.equal(h.messages.length, count);
  admission.release();
});
