import test from 'node:test';
import assert from 'node:assert/strict';
import type { TranscriptEvent } from '@droidex/protocol';
import {
  childSpawnTranscriptEvents,
  firstUserTranscriptEvent,
  ingestTranscriptEvents,
  latestTranscriptActivityForSource,
  normalizeTranscriptUpdate,
} from './transcriptIngestion';
import { estimateTranscriptCost } from './transcriptWindow';
import { textEvent } from '../test/textEvent';

const transcriptEvent = (id: string, overrides: Partial<TranscriptEvent> = {}) =>
  textEvent(id, { appSessionId: 'session-a', author: 'assistant', ...overrides });

test('batched indexes stay private to each retained branch and match single-event ingestion', () => {
  const retained = [
    toolCall('old-call', 'shared', { path: 'old' }, { toolName: 'Read' }),
    transcriptEvent('old-text', {
      author: undefined,
      textUpdate: { kind: 'snapshot', messageId: 'message' },
    }),
  ];
  const cost = estimateTranscriptCost(retained);
  const original = structuredClone(retained);
  const activity = latestTranscriptActivityForSource(retained, 'primary');
  const spawns = childSpawnTranscriptEvents(retained);
  const call = toolCall('new-call', 'new', { path: 'new' }, { toolName: 'Read', ts: 2 });
  const incoming = [
    call,
    toolCall('other-source', 'new', { path: 'child' }, { sourceSessionId: 'child' }),
    transcriptEvent('snapshot', {
      author: undefined,
      text: 'updated',
      textUpdate: { kind: 'snapshot', messageId: 'message' },
    }),
    toolCall('partial', 'new', { line: 2 }, { ts: 3 }),
    toolCall('spawn', 'spawn', { description: 'work' }, { toolName: 'Task' }),
    toolCall('spawn-update', 'spawn', { subagent_type: 'worker' }),
    call,
    transcriptEvent('result', { kind: 'tool_result', toolUseId: 'new', isError: true }),
  ];
  const batch = ingestTranscriptEvents(retained, cost, incoming);
  let sequential = { events: retained, estimatedCost: cost };
  for (const event of incoming) {
    sequential = ingestTranscriptEvents(sequential.events, sequential.estimatedCost, [event]);
  }
  assert.deepEqual([...batch.events], [...sequential.events]);
  assert.equal(batch.estimatedCost, sequential.estimatedCost);
  assert.equal(batch.estimatedCost, estimateTranscriptCost(batch.events));
  const batchPrimary = latestTranscriptActivityForSource(batch.events, 'primary');
  const batchChild = latestTranscriptActivityForSource(batch.events, 'child');
  const batchSpawns = childSpawnTranscriptEvents(batch.events);
  assert.deepEqual(batchPrimary, latestTranscriptActivityForSource(sequential.events, 'primary'));
  assert.deepEqual(batchChild, latestTranscriptActivityForSource(sequential.events, 'child'));
  assert.deepEqual(batchSpawns, childSpawnTranscriptEvents(sequential.events));
  assert.deepEqual(retained, original);
  assert.equal(latestTranscriptActivityForSource(retained, 'primary'), activity);
  assert.deepEqual(childSpawnTranscriptEvents(retained), spawns);
  const branch = ingestTranscriptEvents(retained, cost, [call]);
  assert.deepEqual([...branch.events], [...original, call]);
  assert.equal(latestTranscriptActivityForSource(branch.events, 'primary'), call);
  assert.deepEqual([...batch.events], [...sequential.events]);
  assert.equal(latestTranscriptActivityForSource(batch.events, 'primary'), batchPrimary);
  assert.equal(latestTranscriptActivityForSource(batch.events, 'child'), batchChild);
  assert.deepEqual(childSpawnTranscriptEvents(batch.events), batchSpawns);
  assert.deepEqual(ingestTranscriptEvents(retained, cost, []).events, original);
  assert.equal(ingestTranscriptEvents(retained, cost, [retained[0]]).change, null);
});

/** A streamed tool-call snapshot: no author or text, merged by `toolUseId`. */
function toolCall(
  id: string,
  toolUseId: string,
  toolArgs: Record<string, unknown>,
  overrides: Partial<TranscriptEvent> = {},
): TranscriptEvent {
  return transcriptEvent(id, {
    author: undefined,
    kind: 'tool_call',
    text: undefined,
    toolUseId,
    toolArgs,
    ...overrides,
  });
}

test('ingestion preserves literal text-delta dedupe and retained identity semantics', () => {
  const retained = transcriptEvent('retained', { author: undefined, text: 'A' });
  const repeatedDelta = transcriptEvent('delta', {
    author: undefined,
    text: 'B',
    ts: 2,
  });

  const result = ingestTranscriptEvents([retained], estimateTranscriptCost([retained]), [
    retained,
    repeatedDelta,
    repeatedDelta,
  ]);

  assert.deepEqual(result.change, {
    kind: 'append',
    previousLength: 1,
    firstChangedIndex: 0,
    primaryTextChangedIndex: 0,
  });
  assert.deepEqual(result.events, [
    {
      ...retained,
      text: 'ABB',
      endTs: 2,
    },
  ]);
  assert.equal(result.estimatedCost, estimateTranscriptCost(result.events));
});


test('primary text provenance is not masked by an earlier worker mutation', () => {
  const retained = [
    transcriptEvent('worker-start', {
      author: undefined,
      role: 'worker',
      sourceSessionId: 'child-a',
      text: 'worker ',
      textUpdate: { messageId: 'worker-message', kind: 'delta' },
    }),
    transcriptEvent('primary-start', {
      author: undefined,
      text: 'primary ',
      textUpdate: { messageId: 'primary-message', kind: 'delta' },
    }),
  ];
  const result = ingestTranscriptEvents(retained, estimateTranscriptCost(retained), [
    transcriptEvent('worker-delta', {
      author: undefined,
      role: 'worker',
      sourceSessionId: 'child-a',
      text: 'w',
      textUpdate: { messageId: 'worker-message', kind: 'delta' },
      ts: 2,
    }),
    transcriptEvent('primary-delta', {
      author: undefined,
      text: 'p',
      textUpdate: { messageId: 'primary-message', kind: 'delta' },
      ts: 3,
    }),
  ]);

  assert.equal(result.change?.firstChangedIndex, 0);
  assert.equal(result.change?.primaryTextChangedIndex, 1);
  assert.equal(result.events[1]?.text, 'primary p');
});

test('ingestion reports the first changed index and leaves duplicate-only runs untouched', () => {
  const retained = [transcriptEvent('retained-1'), transcriptEvent('retained-2')];
  const appended = transcriptEvent('appended', { ts: 3 });

  const changed = ingestTranscriptEvents(retained, estimateTranscriptCost(retained), [
    retained[0],
    appended,
  ]);
  const unchanged = ingestTranscriptEvents(retained, estimateTranscriptCost(retained), retained);

  assert.deepEqual(changed.change, {
    kind: 'append',
    previousLength: 2,
    firstChangedIndex: 2,
  });
  assert.equal(unchanged.change, null);
  assert.equal(unchanged.events, retained);
});

test('ingestion merges one streamed tool call and keeps distinct calls separate', () => {
  const retained = toolCall('tool-call', 'tool-use-1', { path: '/tmp/file' }, { toolName: 'Read' });
  const partial = toolCall(
    'tool-partial',
    'tool-use-1',
    { line: 12 },
    { ts: 2, text: 'Live output' },
  );
  const distinct = toolCall(
    'tool-call-2',
    'tool-use-2',
    { path: '/tmp/other' },
    { toolName: 'Read', ts: 3 },
  );

  const result = ingestTranscriptEvents([retained], estimateTranscriptCost([retained]), [
    partial,
    distinct,
  ]);

  assert.deepEqual(result.events, [
    {
      ...retained,
      toolArgs: { path: '/tmp/file', line: 12 },
      text: 'Live output',
      endTs: 2,
    },
    distinct,
  ]);
  assert.deepEqual(result.change, {
    kind: 'append',
    previousLength: 1,
    firstChangedIndex: 0,
  });
  assert.equal(result.estimatedCost, estimateTranscriptCost(result.events));
});

test('a live-only tool-call snapshot is kept once the stored call joins it', () => {
  const started = toolCall(
    'started',
    'tool-use-1',
    {},
    { toolName: 'Canvas write', transient: true },
  );
  const named = toolCall('named', 'tool-use-1', { designId: 'a' }, { transient: true, ts: 2 });
  const stored = toolCall('stored', 'tool-use-1', { designId: 'a' }, { ts: 3 });

  const live = ingestTranscriptEvents([], 0, [started, named]);
  assert.equal(live.events[0]?.transient, true);
  const joined = ingestTranscriptEvents(live.events, live.estimatedCost, [stored]);
  assert.equal(joined.events.length, 1);
  assert.equal(joined.events[0]?.id, 'started');
  assert.equal(joined.events[0]?.transient, undefined);
});

test('ingestion keeps the latest targeted Canvas activity across tool-call snapshots', () => {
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
    const call = toolCall(
      'canvas-first',
      activity.toolUseId,
      {},
      {
        toolName: 'Canvas',
        canvasActivity: { ...activity, designIds: previous },
      },
    );
    const tail = transcriptEvent('tail');
    const seeded = ingestTranscriptEvents([], estimateTranscriptCost([]), [call, tail]);
    const snapshot = toolCall(
      'canvas-later',
      activity.toolUseId,
      {},
      {
        canvasActivity:
          next === undefined
            ? undefined
            : { ...activity, designIds: next, message: 'Updating Canvas' },
        ts: 2,
      },
    );

    const result = ingestTranscriptEvents(seeded.events, seeded.estimatedCost, [snapshot]);

    assert.equal(result.events.length, 2);
    assert.deepEqual(result.events[0]?.canvasActivity, {
      ...activity,
      designIds: expected,
      message,
    });
    assert.equal(result.estimatedCost, estimateTranscriptCost(result.events));
  }
});

test('interleaved snapshots of parallel tool calls merge by id instead of duplicating', () => {
  const callA1 = toolCall(
    'call-a-1',
    'tool-use-a',
    { command: 'git branch' },
    { toolName: 'Bash' },
  );
  const callB1 = toolCall(
    'call-b-1',
    'tool-use-b',
    { path: '/tmp/file' },
    { toolName: 'Read', ts: 2 },
  );
  const thought = transcriptEvent('thought', {
    author: undefined,
    kind: 'thinking',
    text: 'working',
    ts: 3,
  });
  const seeded = ingestTranscriptEvents([], estimateTranscriptCost([]), [callA1, callB1, thought]);

  const callA2 = toolCall('call-a-2', 'tool-use-a', { description: 'list branches' }, { ts: 4 });
  const callB2 = toolCall('call-b-2', 'tool-use-b', { line: 12 }, { ts: 5 });
  const result = ingestTranscriptEvents(seeded.events, seeded.estimatedCost, [callA2, callB2]);

  assert.equal(result.events.length, 3);
  assert.deepEqual(result.events[0], {
    ...callA1,
    toolArgs: { command: 'git branch', description: 'list branches' },
    endTs: 4,
  });
  assert.deepEqual(result.events[1], {
    ...callB1,
    toolArgs: { path: '/tmp/file', line: 12 },
    endTs: 5,
  });
  assert.equal(result.events[2], thought);
  assert.deepEqual(result.change, {
    kind: 'append',
    previousLength: 3,
    firstChangedIndex: 0,
  });
  assert.equal(result.estimatedCost, estimateTranscriptCost(result.events));
});

test('a tool-call snapshot never merges into another source\u2019s call', () => {
  const call = toolCall('call-1', 'tool-use-a', { command: 'git branch' }, { toolName: 'Bash' });
  const seeded = ingestTranscriptEvents([], estimateTranscriptCost([]), [call]);

  const foreign = toolCall(
    'call-foreign',
    'tool-use-a',
    { command: 'git status' },
    { sourceSessionId: 'child-1', toolName: 'Bash', ts: 2 },
  );
  const result = ingestTranscriptEvents(seeded.events, seeded.estimatedCost, [foreign]);

  assert.deepEqual(result.events, [call, foreign]);
  assert.deepEqual(result.change, {
    kind: 'append',
    previousLength: 1,
    firstChangedIndex: 1,
  });
});

test('a prepended history page shifts streamed tool-call merge targets', () => {
  const call = toolCall('call-1', 'tool-use-a', { command: 'git log' }, { toolName: 'Bash' });
  const tail = transcriptEvent('tail', { ts: 2 });
  const seeded = ingestTranscriptEvents([], estimateTranscriptCost([]), [call, tail]);

  const older = transcriptEvent('older', { ts: 0 });
  const normalized = normalizeTranscriptUpdate(seeded.events, [older, ...seeded.events], {
    kind: 'prepend',
    previousLength: 2,
    firstChangedIndex: 0,
    insertedCount: 1,
  });

  const snapshot = toolCall('call-1-later', 'tool-use-a', { description: 'later args' }, { ts: 3 });
  const result = ingestTranscriptEvents(normalized, estimateTranscriptCost(normalized), [snapshot]);

  assert.equal(result.events.length, 3);
  assert.equal(result.events[0], older);
  assert.deepEqual(result.events[1], {
    ...call,
    toolArgs: { command: 'git log', description: 'later args' },
    endTs: 3,
  });
  assert.equal(result.events[2], tail);
  assert.deepEqual(result.change, {
    kind: 'append',
    previousLength: 3,
    firstChangedIndex: 1,
  });
  assert.equal(result.estimatedCost, estimateTranscriptCost(result.events));
});

test('interleaved native messages keep source, kind, and item boundaries through history prepends', () => {
  const message = (
    id: string,
    sourceSessionId: string,
    messageId: string,
    text: string,
    overrides: Partial<TranscriptEvent> = {},
  ) =>
    transcriptEvent(id, {
      author: undefined,
      role: 'worker',
      sourceSessionId,
      text,
      textUpdate: { messageId, kind: 'delta' },
      ...overrides,
    });
  const commentary = message('commentary', 'child-a', 'commentary', 'Starting');
  const final = message('final', 'child-a', 'final', 'Partial');
  const sibling = message('sibling', 'child-b', 'commentary', 'Sibling');
  const thought = message('thought', 'child-a', 'commentary', 'Thinking', { kind: 'thinking' });
  const status = transcriptEvent('status', {
    author: undefined,
    sourceSessionId: 'child-a',
    kind: 'status',
    text: 'Waiting',
    ts: 2,
  });
  const seeded = ingestTranscriptEvents([], estimateTranscriptCost([]), [
    commentary,
    final,
    sibling,
    thought,
    status,
  ]);
  const streamed = ingestTranscriptEvents(seeded.events, seeded.estimatedCost, [
    message('commentary-delta', 'child-a', 'commentary', ' checks'),
    message('sibling-delta', 'child-b', 'commentary', ' output'),
    message('thought-delta', 'child-a', 'commentary', ' ahead', { kind: 'thinking' }),
    message('final-snapshot', 'child-a', 'final', 'Complete answer', {
      ts: 3,
      textUpdate: { messageId: 'final', kind: 'snapshot' },
    }),
  ]);
  assert.deepEqual(
    streamed.events.map((event) => [event.id, event.text]),
    [
      ['commentary', 'Starting checks'],
      ['final', 'Complete answer'],
      ['sibling', 'Sibling output'],
      ['thought', 'Thinking ahead'],
      ['status', 'Waiting'],
    ],
  );
  const reset = ingestTranscriptEvents(streamed.events, streamed.estimatedCost, [
    message('final', 'child-a', 'final', '', {
      textUpdate: { messageId: 'final', kind: 'snapshot' },
    }),
  ]);
  assert.equal(reset.events.length, 5);
  assert.equal(reset.events[1].text, '');
  const older = transcriptEvent('older', { ts: 0 });
  const normalized = normalizeTranscriptUpdate(streamed.events, [older, ...streamed.events], {
    kind: 'prepend',
    previousLength: 5,
    firstChangedIndex: 0,
    insertedCount: 1,
  });
  const result = ingestTranscriptEvents(normalized, estimateTranscriptCost(normalized), [
    message('final-suffix', 'child-a', 'final', '.', { ts: 4 }),
  ]);
  assert.equal(result.events.length, 6);
  assert.equal(result.events[2].text, 'Complete answer.');
  assert.equal(result.events[1], streamed.events[0]);
  assert.equal(result.events[3], streamed.events[2]);
  assert.equal(result.change?.firstChangedIndex, 2);
  assert.equal(latestTranscriptActivityForSource(result.events, 'child-a'), result.events[2]);
  const restored = normalizeTranscriptUpdate(result.events, [...result.events], {
    kind: 'reset',
    previousLength: result.events.length,
    firstChangedIndex: 0,
  });
  assert.equal(latestTranscriptActivityForSource(restored, 'child-a'), restored[2]);
  assert.equal(result.estimatedCost, estimateTranscriptCost(result.events));
});

test('retained event IDs are indexed once for small and large batches', () => {
  const retainedCount = 256;
  for (const batchSize of [1, 2, 4, 7]) {
    let retainedIdReads = 0;
    const retained = retainedEvents(retainedCount, () => {
      retainedIdReads += 1;
    });
    const incoming = Array.from({ length: batchSize }, (_, index) =>
      transcriptEvent(`small-${batchSize}-${index}`, { ts: retainedCount + index }),
    );

    const first = ingestTranscriptEvents(retained, 1, incoming);

    assert.equal(retainedIdReads, retainedCount);
    retainedIdReads = 0;
    ingestTranscriptEvents(first.events, first.estimatedCost, [
      transcriptEvent(`small-follow-up-${batchSize}`),
    ]);
    assert.equal(retainedIdReads, 0);
  }

  let retainedIdReads = 0;
  const retained = retainedEvents(retainedCount, () => {
    retainedIdReads += 1;
  });
  const incoming = Array.from({ length: 24 }, (_, index) =>
    transcriptEvent(`large-${index}`, { ts: retainedCount + index }),
  );

  ingestTranscriptEvents(retained, 1, incoming);

  assert.equal(retainedIdReads, retainedCount);
});

test('a live-tail delta copies bounded chunk state instead of retained history', () => {
  const retained = Array.from({ length: 3_001 }, (_, index) =>
    transcriptEvent(`retained-${index}`, {
      author: index === 3_000 ? undefined : 'assistant',
      text: index === 3_000 ? 'A' : `settled ${index}`,
      ts: index,
    }),
  );
  const initialized = ingestTranscriptEvents(retained, estimateTranscriptCost(retained), [
    transcriptEvent('initialize', { author: undefined, text: 'C', ts: 3_001 }),
  ]);
  const beforeStreaming = initialized.events;
  const delta = transcriptEvent('delta', {
    author: undefined,
    text: 'B',
    ts: 3_002,
  });

  const streamed = ingestTranscriptEvents(beforeStreaming, initialized.estimatedCost, [delta]);

  assert.equal(beforeStreaming.at(-1)?.text, 'AC');
  assert.equal(streamed.events.length, beforeStreaming.length);
  assert.equal(streamed.events.at(-1)?.text, 'ACB');
  assert.equal(streamed.events[0], beforeStreaming[0]);
  assert.equal(streamed.events[2_999], beforeStreaming[2_999]);
});

test('first-user lookup reuses runtime indexes for a plain hydrated array', () => {
  let idReads = 0;
  const events = [
    transcriptEvent('user-1', {
      author: 'user',
      text: 'hello',
    }),
    transcriptEvent('assistant-1'),
  ].map((event) => {
    Object.defineProperty(event, 'id', {
      configurable: true,
      enumerable: true,
      get: () => {
        idReads += 1;
        return event.kind === 'text' && event.author === 'user' ? 'user-1' : 'assistant-1';
      },
    });
    return event;
  });

  assert.equal(firstUserTranscriptEvent(events)?.author, 'user');
  const readsAfterFirstLookup = idReads;
  assert.ok(readsAfterFirstLookup > 0);
  assert.equal(firstUserTranscriptEvent(events)?.author, 'user');
  assert.equal(idReads, readsAfterFirstLookup);
});

function retainedEvents(count: number, onIdRead: () => void): TranscriptEvent[] {
  return Array.from({ length: count }, (_, index) => {
    const event = transcriptEvent(`retained-${index}`, { ts: index });
    Object.defineProperty(event, 'id', {
      configurable: true,
      enumerable: true,
      get: () => {
        onIdRead();
        return `retained-${index}`;
      },
    });
    return event;
  });
}
