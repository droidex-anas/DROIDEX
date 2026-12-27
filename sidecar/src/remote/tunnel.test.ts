import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { test } from 'node:test';
import { SendBudget, Tunnel, type TunnelFrame } from '../../../packages/remote/src/tunnel';

const UNLIMITED = { bytesPerSecond: Number.MAX_SAFE_INTEGER, framesPerSecond: 1_000_000 };

function tunnelPair(messageCount: number) {
  const received: unknown[] = [];
  const events = new EventEmitter();
  const delivered = once(events, 'delivered');
  const fail = (error: unknown) => events.emit('error', error);
  const sentChars: number[] = [];
  let maxUnackedChars = 0;
  let largestChunk = 0;
  let zippedChunks = 0;
  // Each side delivers on a later turn, like a socket, so the window matters.
  const deliver = (target: () => Tunnel, frame: TunnelFrame) => {
    setImmediate(() => {
      void target()
        .receive(JSON.parse(JSON.stringify(frame)))
        .catch(fail);
    });
    return Promise.resolve();
  };
  const sender: Tunnel = new Tunnel({
    write: (frame) => {
      if (frame.type === 'chunk') {
        sentChars.push(frame.data.length);
        const unacked = sentChars.slice(acked).reduce((sum, chars) => sum + chars, 0);
        maxUnackedChars = Math.max(maxUnackedChars, unacked);
        largestChunk = Math.max(largestChunk, frame.data.length);
        if (frame.zip) zippedChunks += 1;
      }
      return deliver(() => receiver, frame);
    },
    deliver: () => fail(new Error('sender received a message')),
    fail,
    budget: new SendBudget(UNLIMITED),
    maxReceiveChars: 1024,
  });
  let acked = 0;
  const receiver: Tunnel = new Tunnel({
    write: (frame) => {
      if (frame.type === 'ack') acked = frame.seq;
      return deliver(() => sender, frame);
    },
    deliver: (message) => {
      received.push(message);
      if (received.length === messageCount) events.emit('delivered');
    },
    fail,
    budget: new SendBudget(UNLIMITED),
    maxReceiveChars: 64 * 1024 * 1024,
  });
  return {
    sender,
    received,
    delivered,
    stats: () => ({ maxUnackedChars, largestChunk, zippedChunks }),
  };
}

test(
  'tunnel delivers large and small messages in order within the window',
  { timeout: 10_000 },
  async () => {
    const { sender, received, delivered, stats } = tunnelPair(3);
    const large = randomBytes(600_000).toString('base64');
    sender.send({ n: 1 });
    sender.send({ n: 2, large });
    sender.send({ n: 3 });

    await delivered;

    assert.deepEqual(received, [{ n: 1 }, { n: 2, large }, { n: 3 }]);
    // Ciphertext adds a third, and older relays close a browser with 256 KiB waiting.
    assert.ok(stats().maxUnackedChars * (4 / 3) < 256 * 1024);
    assert.ok(stats().largestChunk <= 40_000);
    assert.equal(stats().zippedChunks, 0);
    assert.equal(sender.queuedChars, 0);
  },
);

test('large compressible packets reassemble across compressed chunks in order', async () => {
  const { sender, received, delivered, stats } = tunnelPair(2);
  const large = randomBytes(40_000).toString('base64') + 'abcdefgh'.repeat(3_333);
  sender.send({ n: 1 });
  sender.send({ n: 2, large });

  await delivered;

  assert.deepEqual(received, [{ n: 1 }, { n: 2, large }]);
  assert.ok(stats().zippedChunks > 1, `compressed chunks: ${String(stats().zippedChunks)}`);
});

test('live updates leave in step without waiting for acknowledgements', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const packets: string[] = [];
  const tunnel = new Tunnel({
    write: (frame) => {
      if (frame.type === 'chunk') packets.push(frame.data);
      return Promise.resolve();
    },
    deliver: () => undefined,
    fail: () => undefined,
    budget: new SendBudget(UNLIMITED),
    maxReceiveChars: 1024,
  });
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  tunnel.send(1);
  await settle();
  assert.deepEqual(packets, ['[1]']);
  for (let n = 2; n <= 24; n += 2) {
    tunnel.send(n);
    tunnel.send(n + 1);
    await settle();
    t.mock.timers.tick(50);
    await settle();
  }
  assert.deepEqual(packets.slice(0, 3), ['[1]', '[2,3]', '[4,5]']);
  assert.equal(packets.length, 12);

  await tunnel.receive({ type: 'ack', seq: 12 });
  await settle();
  assert.equal(packets.at(-1), '[24,25]');
});

test('tunnel rejects a frame that skips the sequence', async () => {
  const tunnel = new Tunnel({
    write: () => Promise.resolve(),
    deliver: () => undefined,
    fail: () => undefined,
    budget: new SendBudget(UNLIMITED),
    maxReceiveChars: 1024,
  });

  await assert.rejects(
    tunnel.receive({ type: 'chunk', seq: 2, end: true, zip: false, data: '[]' }),
    /out of order/,
  );
});

test('flush resolves only after the last message is written, so a closing reason reaches the browser', async () => {
  const written: TunnelFrame[] = [];
  let finishWrite = () => {};
  const tunnel = new Tunnel({
    write: (frame) =>
      new Promise<void>((resolve) => {
        finishWrite = () => {
          written.push(frame);
          resolve();
        };
      }),
    deliver: () => undefined,
    fail: () => undefined,
    budget: new SendBudget(UNLIMITED),
    maxReceiveChars: 1024,
  });
  tunnel.send({ type: 'denied' });
  let flushed = false;
  const flush = tunnel.flush().then(() => {
    flushed = true;
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(flushed, false);

  finishWrite();
  await flush;
  assert.deepEqual(
    written.map((frame) => (frame.type === 'chunk' ? frame.data : '')),
    ['[{"type":"denied"}]'],
  );
  await tunnel.flush();
});

test('send budget waits once a second of frames is spent', () => {
  let now = 10_000;
  const budget = new SendBudget({ bytesPerSecond: 1000, framesPerSecond: 2 }, () => now);

  assert.equal(budget.reserve(400), 0);
  assert.equal(budget.reserve(400), 0);
  assert.equal(budget.reserve(10), 1000);
  now += 999;
  assert.equal(budget.reserve(10), 1);
  now += 1;
  assert.equal(budget.reserve(10), 0);
});
