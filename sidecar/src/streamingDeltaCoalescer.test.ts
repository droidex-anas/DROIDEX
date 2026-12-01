import assert from 'node:assert/strict';
import test from 'node:test';

import type { TranscriptEvent } from '@droidex/protocol';
import { StreamingDeltaCoalescer, streamingEventOwner } from './streamingDeltaCoalescer.js';
import { transcriptDelta } from './testing/transcriptEventFixture.js';

const WINDOW_MS = 40;
const SETTLE_MARGIN_MS = 25;

function createCoalescer(
  overrides: {
    windowMs?: number;
    maxBytes?: number;
    failFor?: (event: TranscriptEvent) => boolean;
  } = {},
) {
  const delivered: TranscriptEvent[] = [];
  const coalescer = new StreamingDeltaCoalescer({
    windowMs: overrides.windowMs ?? WINDOW_MS,
    maxBytes: overrides.maxBytes ?? 64 * 1024,
    deliver: (event) => {
      if (overrides.failFor?.(event)) throw new Error(`deliver failed for ${event.id}`);
      delivered.push(event);
    },
  });
  return { coalescer, delivered };
}

function childDelta(
  id: string,
  childSessionId: string,
  overrides: Partial<TranscriptEvent> = {},
): TranscriptEvent {
  return transcriptDelta(id, {
    appSessionId: 'parent-1',
    sourceSessionId: childSessionId,
    role: 'worker',
    ...overrides,
  });
}

test('a turn opens at tick speed and then coalesces for the full window, unless the window is disabled', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const waitTicks = () => t.mock.timers.tick(5);
  const waitWindow = () => t.mock.timers.tick(WINDOW_MS + SETTLE_MARGIN_MS);
  const { coalescer, delivered } = createCoalescer();

  coalescer.accept(childDelta('a1', 'child-1', { text: 'He' }));
  assert.equal(delivered.length, 0, 'nothing is published synchronously');
  waitTicks();
  assert.deepEqual(
    delivered.map((event) => event.text),
    ['He'],
  );

  coalescer.accept(childDelta('a2', 'child-1', { text: 'llo', ts: 2 }));
  coalescer.accept(childDelta('a3', 'child-1', { text: ' there', ts: 3 }));
  waitTicks();
  assert.equal(delivered.length, 1, 'steady-state deltas keep the full coalescing window');
  waitWindow();
  assert.deepEqual(
    delivered.map((event) => event.text),
    ['He', 'llo there'],
  );

  coalescer.endTurn('parent-1', 'child-1');
  coalescer.accept(childDelta('b1', 'child-1', { text: 'next turn' }));
  waitTicks();
  assert.equal(delivered.length, 3, 'the next turn opens at tick speed again');

  const unbuffered = createCoalescer({ windowMs: 0 });
  unbuffered.coalescer.accept(childDelta('c1', 'child-1'));
  unbuffered.coalescer.accept(childDelta('c2', 'child-1'));
  assert.deepEqual(
    unbuffered.delivered.map((event) => event.id),
    ['c1', 'c2'],
  );
});

test('concurrent children each keep their own coalescing run', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { coalescer, delivered } = createCoalescer();

  // Open both turns so both sources are past their first-run flush.
  coalescer.accept(childDelta('a0', 'child-a', { text: 'A' }));
  coalescer.accept(childDelta('b0', 'child-b', { text: 'B' }));
  t.mock.timers.tick(5);
  assert.equal(delivered.length, 2);

  for (let index = 1; index <= 4; index += 1) {
    coalescer.accept(childDelta(`a${String(index)}`, 'child-a', { text: 'a', ts: index }));
    coalescer.accept(childDelta(`b${String(index)}`, 'child-b', { text: 'b', ts: index }));
  }
  assert.equal(delivered.length, 2, 'interleaved siblings must not flush each other');
  t.mock.timers.tick(WINDOW_MS + SETTLE_MARGIN_MS);

  assert.deepEqual(
    delivered.map((event) => [event.sourceSessionId, event.text]),
    [
      ['child-a', 'A'],
      ['child-b', 'B'],
      ['child-a', 'aaaa'],
      ['child-b', 'bbbb'],
    ],
  );
});

test('a non-mergeable event lands behind its own source and ahead of nothing else', async () => {
  const { coalescer, delivered } = createCoalescer({ windowMs: 1_000 });

  coalescer.accept(childDelta('a1', 'child-a', { text: 'thinking', kind: 'thinking' }));
  coalescer.accept(childDelta('b1', 'child-b', { text: 'other child' }));
  coalescer.accept(
    childDelta('a2', 'child-a', { kind: 'tool_result', text: 'result', toolUseId: 'tool-1' }),
  );

  assert.deepEqual(
    delivered.map((event) => event.id),
    ['a1', 'a2'],
    'child A flushes its own run then appends the result; child B stays buffered',
  );
  coalescer.flushAll();
  assert.deepEqual(
    delivered.map((event) => event.id),
    ['a1', 'a2', 'b1'],
  );
});

test('the byte budget flushes early without dropping or truncating content', () => {
  const { coalescer, delivered } = createCoalescer({ windowMs: 1_000, maxBytes: 400 });

  coalescer.accept(childDelta('a', 'child-1', { text: 'a'.repeat(120) }));
  coalescer.accept(childDelta('b', 'child-1', { text: 'b'.repeat(120) }));
  coalescer.accept(childDelta('c', 'child-1', { text: 'c'.repeat(1_000) }));
  coalescer.flushAll();

  assert.equal(
    delivered.map((event) => event.text ?? '').join(''),
    `${'a'.repeat(120)}${'b'.repeat(120)}${'c'.repeat(1_000)}`,
  );
  assert.equal(
    delivered.every((event) => (event.text?.length ?? 0) > 0),
    true,
  );
});

test('a kind change ends the buffered run before the next kind', () => {
  const { coalescer, delivered } = createCoalescer({ windowMs: 1_000 });

  coalescer.accept(childDelta('thinking', 'child-1', { kind: 'thinking' }));
  coalescer.accept(childDelta('answer', 'child-1', { kind: 'text' }));
  assert.deepEqual(
    delivered.map((event) => event.id),
    ['thinking'],
  );
  coalescer.flushAll();
  assert.deepEqual(
    delivered.map((event) => event.id),
    ['thinking', 'answer'],
  );
});

test('a user-authored row ends the buffered machine-generated run', () => {
  const { coalescer, delivered } = createCoalescer({ windowMs: 1_000 });

  coalescer.accept(childDelta('thinking', 'child-1', { kind: 'thinking' }));
  coalescer.accept(childDelta('echo', 'child-1', { author: 'user' }));

  assert.deepEqual(
    delivered.map((event) => event.id),
    ['thinking', 'echo'],
  );
});

test('primary rows from different source sessions do not merge', () => {
  const { coalescer, delivered } = createCoalescer({ windowMs: 1_000 });

  coalescer.accept(transcriptDelta('d', { kind: 'text' }));
  coalescer.accept(transcriptDelta('e', { kind: 'text', sourceSessionId: 'source-2' }));
  coalescer.flushAll();

  assert.deepEqual(
    delivered.map((event) => [event.id, event.sourceSessionId, event.text]),
    [
      ['d', 'source-1', 'd'],
      ['e', 'source-2', 'e'],
    ],
  );
});

test('tool_call deltas of one toolUseId collapse onto the latest snapshot', () => {
  const { coalescer, delivered } = createCoalescer({ windowMs: 1_000 });

  coalescer.accept(
    transcriptDelta('a', { kind: 'tool_call', text: undefined, toolUseId: 'tool-1', ts: 10 }),
  );
  coalescer.accept(
    transcriptDelta('b', {
      kind: 'tool_call',
      text: undefined,
      toolName: 'Edit',
      toolUseId: 'tool-1',
      toolArgs: { path: '/tmp/file' },
      ts: 12,
    }),
  );
  coalescer.accept(
    transcriptDelta('c', {
      kind: 'tool_call',
      text: undefined,
      toolUseId: 'tool-1',
      toolArgs: { content: 'body' },
      ts: 14,
    }),
  );
  coalescer.accept(
    transcriptDelta('d', { kind: 'tool_call', text: undefined, toolUseId: 'tool-2', ts: 16 }),
  );
  coalescer.flushAll();

  assert.deepEqual(
    delivered.map((event) => [event.id, event.toolName, event.toolArgs, event.endTs]),
    [
      ['a', 'Edit', { path: '/tmp/file', content: 'body' }, 14],
      ['d', undefined, undefined, undefined],
    ],
  );
});

test('coalesced tool calls keep the latest output and targeted Canvas activity', () => {
  const activity: NonNullable<TranscriptEvent['canvasActivity']> = {
    toolUseId: 'canvas-call',
    action: 'write',
    designIds: [],
    state: 'running',
    message: 'Writing Canvas',
  };
  const cases = [
    { previous: [], next: ['design-1'], expected: ['design-1'], message: 'Updating Canvas' },
    {
      previous: ['design-1'],
      next: ['design-2'],
      expected: ['design-2'],
      message: 'Updating Canvas',
    },
    { previous: ['design-1'], next: [], expected: ['design-1'], message: 'Writing Canvas' },
    { previous: ['design-1'], next: undefined, expected: ['design-1'], message: 'Writing Canvas' },
  ];

  for (const { previous, next, expected, message } of cases) {
    const { coalescer, delivered } = createCoalescer();
    coalescer.accept(
      childDelta('canvas-first', 'child-1', {
        kind: 'tool_call',
        text: 'First output',
        toolName: 'Canvas',
        toolUseId: activity.toolUseId,
        canvasActivity: { ...activity, designIds: previous },
      }),
    );
    coalescer.accept(
      childDelta('canvas-later', 'child-1', {
        kind: 'tool_call',
        text: 'Latest output',
        toolUseId: activity.toolUseId,
        canvasActivity:
          next === undefined
            ? undefined
            : { ...activity, designIds: next, message: 'Updating Canvas' },
        ts: 2,
      }),
    );
    coalescer.flushAll();

    assert.equal(delivered.length, 1);
    assert.equal(delivered[0]?.text, 'Latest output');
    assert.deepEqual(delivered[0]?.canvasActivity, {
      ...activity,
      designIds: expected,
      message,
    });
  }
});

test('endTurn forgets the source so its buffered tail cannot be published twice', () => {
  const { coalescer, delivered } = createCoalescer({ windowMs: 1_000 });

  coalescer.accept(childDelta('a1', 'child-a', { text: 'tail' }));
  coalescer.endTurn('parent-1', 'child-a');
  coalescer.endTurn('parent-1', 'child-a');
  coalescer.flushAll();

  assert.deepEqual(
    delivered.map((event) => event.id),
    ['a1'],
  );
});

test('native messages preserve boundaries and snapshots replace buffered deltas', () => {
  const { coalescer, delivered } = createCoalescer({ windowMs: 1_000 });
  for (const [messageId, kind, text] of [
    ['commentary', 'delta', 'Starting '],
    ['commentary', 'delta', 'now.'],
    ['final', 'delta', 'draft'],
    ['final', 'snapshot', ''],
    ['final', 'snapshot', 'Eight checks'],
    ['final', 'delta', ' passed.'],
    ['reset', 'delta', 'clear me'],
    ['reset', 'snapshot', ''],
  ] as const)
    coalescer.accept(
      childDelta(`chunk-${text}`, 'child-a', { text, textUpdate: { messageId, kind } }),
    );
  coalescer.flushAll();
  assert.deepEqual(
    delivered.map(({ text, textUpdate }) => ({ text, textUpdate })),
    [
      { text: 'Starting now.', textUpdate: { messageId: 'commentary', kind: 'delta' } },
      { text: 'Eight checks passed.', textUpdate: { messageId: 'final', kind: 'snapshot' } },
      { text: '', textUpdate: { messageId: 'reset', kind: 'snapshot' } },
    ],
  );
});

test('flushAll delivers every source even when one delivery fails', () => {
  const { coalescer, delivered } = createCoalescer({
    windowMs: 1_000,
    failFor: (event) => event.sourceSessionId === 'child-b',
  });

  coalescer.accept(childDelta('a1', 'child-a', { text: 'a' }));
  coalescer.accept(childDelta('b1', 'child-b', { text: 'b' }));
  coalescer.accept(childDelta('c1', 'child-c', { text: 'c' }));

  assert.throws(() => coalescer.flushAll(), /deliver failed for b1/);
  assert.deepEqual(
    delivered.map((event) => event.id),
    ['a1', 'c1'],
  );
  assert.doesNotThrow(() => coalescer.flushAll());
});

test('streamingEventOwner keys primaries by session and children by child id', () => {
  assert.equal(
    streamingEventOwner({
      id: 'p',
      appSessionId: 'app-1',
      sourceSessionId: 'provider-1',
      role: 'primary',
      ts: 1,
      kind: 'text',
    }),
    'app-1',
  );
  assert.equal(streamingEventOwner(childDelta('c', 'child-9')), 'child-9');
});
