import assert from 'node:assert/strict';
import test from 'node:test';

import type { NormalizedEvent } from '../../normalize.js';
import { codexSession, fakeClient } from './codexTestSupport.js';

// Records every request and resolves `waitFor(method)` when it first arrives.
function rig() {
  const calls: [string, Record<string, unknown>][] = [];
  const waiters = new Map<string, { count: number; resolve(): void }[]>();
  const { client, notifications } = fakeClient((method, params) => {
    calls.push([method, params]);
    const waiting = waiters.get(method) ?? [];
    for (const waiter of waiting) {
      waiter.count -= 1;
      if (waiter.count === 0) waiter.resolve();
    }
    waiters.set(
      method,
      waiting.filter((waiter) => waiter.count > 0),
    );
    if (method === 'thread/resume') return { thread: { id: 'thread-1' }, model: 'model' };
    if (method === 'turn/start') return { turn: { id: 'turn-1' } };
    if (method === 'review/start') return { turn: { id: 'turn-r' }, reviewThreadId: 'thread-1' };
    if (method === 'thread/compact/start') return {};
    return undefined;
  });
  const waitFor = (method: string, count = 1) =>
    new Promise<void>((resolve) => {
      const waiting = waiters.get(method) ?? [];
      waiting.push({ count, resolve });
      waiters.set(method, waiting);
    });
  return { calls, client, notifications, waitFor };
}

async function collect(stream: AsyncGenerator<NormalizedEvent, void, undefined>) {
  const events: NormalizedEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

test('a spoken turn during typed setup keeps its reply and Stop target', async (t) => {
  const { calls, client, notifications } = rig();
  const session = codexSession(client, 'app-1');
  t.after(() => session.close());
  await session.open('thread-1');
  const running: boolean[] = [];
  const replies: string[] = [];
  session.onDelegatedTurn((active) => running.push(active));
  session.onBackgroundEvent(({ transcript }) => {
    if (transcript?.text) replies.push(transcript.text);
  });
  const refused = collect(session.stream('typed', undefined, false, () => false));
  const concurrent = assert.rejects(session.stream('second').next(), /already running/);
  const threadId = 'thread-1';
  notifications.get('turn/started')?.({ threadId, turn: { id: 'voice' } });
  notifications.get('item/agentMessage/delta')?.({
    threadId,
    turnId: 'voice',
    itemId: 'reply',
    delta: 'spoken answer',
  });
  await concurrent;
  assert.deepEqual(await refused, []);
  await session.interrupt();
  notifications.get('turn/completed')?.({ threadId, turn: { id: 'voice', status: 'interrupted' } });
  assert.deepEqual(running, [true, false]);
  assert.deepEqual(replies, ['spoken answer']);
  assert.equal(calls.find(([method]) => method === 'turn/interrupt')?.[1].turnId, 'voice');
  assert.ok(!calls.some(([method]) => method === 'turn/start'));
});

test('Codex rechecks delivery when closed during setup', async () => {
  const { client } = rig();
  const session = codexSession(client, 'app-1');
  await session.open('thread-1');
  const pending = collect(session.stream('typed', undefined, false, () => !session.isClosed));
  await Promise.all([session.close(), pending]);
});

test('/compact routes to the compaction operation instead of a model turn', async () => {
  const { calls, client, notifications, waitFor } = rig();
  const session = codexSession(client, 'app-1');
  try {
    await session.open('thread-1');
    const compacted = waitFor('thread/compact/start');
    // The compaction itself answers no turn; its turn arrives as a
    // notification, the way the app-server reports it.
    const events = collect(session.stream('/compact'));
    await compacted;
    notifications.get('turn/started')?.({ threadId: 'thread-1', turn: { id: 'turn-c' } });
    notifications.get('turn/completed')?.({
      threadId: 'thread-1',
      turn: { id: 'turn-c', status: 'completed' },
    });
    await events;

    assert.deepEqual(calls.find(([method]) => method === 'thread/compact/start')?.[1], {
      threadId: 'thread-1',
    });
    assert.equal(
      calls.some(([method]) => method === 'turn/start'),
      false,
    );
  } finally {
    await session.close();
  }
});

test('/review routes to a review with its target parsed from the invocation', async () => {
  const { calls, client, notifications, waitFor } = rig();
  const session = codexSession(client, 'app-1');
  try {
    await session.open('thread-1');

    const reviewing = waitFor('review/start');
    const custom = collect(session.stream('/review focus on the migration'));
    await reviewing;
    notifications.get('turn/completed')?.({
      threadId: 'thread-1',
      turn: { id: 'turn-r', status: 'completed' },
    });
    await custom;
    assert.deepEqual(calls.find(([method]) => method === 'review/start')?.[1], {
      threadId: 'thread-1',
      target: { type: 'custom', instructions: 'focus on the migration' },
    });

    const reviewingAgain = waitFor('review/start');
    const bare = collect(session.stream('/review'));
    await reviewingAgain;
    notifications.get('turn/completed')?.({
      threadId: 'thread-1',
      turn: { id: 'turn-r', status: 'completed' },
    });
    await bare;
    assert.deepEqual(calls.filter(([method]) => method === 'review/start')[1]?.[1], {
      threadId: 'thread-1',
      target: { type: 'uncommittedChanges' },
    });
    assert.equal(
      calls.some(([method]) => method === 'turn/start'),
      false,
    );
  } finally {
    await session.close();
  }
});

test('slash text beyond the exact commands stays model input', async () => {
  const { calls, client, notifications, waitFor } = rig();
  const session = codexSession(client, 'app-1');
  try {
    await session.open('thread-1');
    const started = waitFor('turn/start');
    const events = collect(session.stream('/compact with a summary of blockers'));
    await started;
    notifications.get('turn/completed')?.({
      threadId: 'thread-1',
      turn: { id: 'turn-1', status: 'completed' },
    });
    await events;

    assert.equal(
      calls.some(([method]) => method === 'thread/compact/start'),
      false,
    );
    const turn = calls.find(([method]) => method === 'turn/start');
    assert.deepEqual((turn?.[1].input as { type: string; text: string }[])[0], {
      type: 'text',
      text: '/compact with a summary of blockers',
    });
  } finally {
    await session.close();
  }
});

test('steer refuses harness commands so they queue for the stream that runs them', async () => {
  const { calls, client, notifications, waitFor } = rig();
  const session = codexSession(client, 'app-1');
  try {
    await session.open('thread-1');
    const started = waitFor('turn/start');
    const events = collect(session.stream('work on the migration'));
    await started;
    notifications.get('turn/started')?.({ threadId: 'thread-1', turn: { id: 'turn-1' } });

    assert.equal(await session.steer('/compact', undefined, 'steer-compact'), false);
    assert.equal(await session.steer('/review focus here', undefined, 'steer-review'), false);
    assert.equal(
      calls.some(([method]) => method === 'turn/steer'),
      false,
    );

    notifications.get('turn/completed')?.({
      threadId: 'thread-1',
      turn: { id: 'turn-1', status: 'completed' },
    });
    await events;
  } finally {
    await session.close();
  }
});

test('a turn settled before its start answered is not re-adopted as a stale turn', async () => {
  let turnStarts = 0;
  let markSecondStart: () => void = () => undefined;
  const secondStart = new Promise<void>((resolve) => {
    markSecondStart = resolve;
  });
  const { client, notifications } = fakeClient((method) => {
    if (method === 'thread/resume') return { thread: { id: 'thread-1' }, model: 'model' };
    if (method === 'turn/start') {
      turnStarts += 1;
      if (turnStarts === 1) {
        // The whole first turn outruns its own response: started and
        // completed land before `turn/start` answers.
        notifications.get('turn/started')?.({ threadId: 'thread-1', turn: { id: 'turn-1' } });
        notifications.get('turn/completed')?.({
          threadId: 'thread-1',
          turn: { id: 'turn-1', status: 'completed' },
        });
        return { turn: { id: 'turn-1' } };
      }
      markSecondStart();
      return { turn: { id: 'turn-2' } };
    }
    return undefined;
  });
  const session = codexSession(client, 'app-1');
  try {
    await session.open('thread-1');
    await collect(session.stream('quick turn'));

    // A stale adoption would leave turn-1 behind: the next turn/started would
    // read as a different id and be delegated away from its own stream.
    const events = collect(session.stream('second turn'));
    await secondStart;
    notifications.get('turn/started')?.({ threadId: 'thread-1', turn: { id: 'turn-2' } });
    notifications.get('item/agentMessage/delta')?.({
      threadId: 'thread-1',
      turnId: 'turn-2',
      itemId: 'msg-1',
      delta: 'answer',
    });
    notifications.get('turn/completed')?.({
      threadId: 'thread-1',
      turn: { id: 'turn-2', status: 'completed' },
    });
    const received = await events;
    assert.equal(
      received.some(
        (event) =>
          event.transcript && 'text' in event.transcript && event.transcript.text === 'answer',
      ),
      true,
    );
  } finally {
    await session.close();
  }
});
