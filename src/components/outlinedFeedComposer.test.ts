import assert from 'node:assert/strict';
import test from 'node:test';
import type { TranscriptEvent, TranscriptTurnOutline } from '@droidex/protocol';
import { createOutlinedFeedComposer, createOutlinedTailSplitter } from './outlinedFeedComposer';
import {
  mergeTurnRanges,
  nextUnloadedTurnSlice,
  type SessionTurnHistory,
} from '../lib/transcriptTurnOutline';
import type { FeedItem } from './chatFeed';

function makeEvent(
  id: string,
  seq: number | undefined,
  text: string,
  author?: 'user',
): TranscriptEvent {
  return {
    id,
    appSessionId: 'app-1',
    sourceSessionId: 'app-1',
    role: 'primary',
    ts: seq ?? 9_999,
    ...(seq !== undefined ? { seq } : {}),
    kind: 'text',
    text,
    ...(author ? { author } : {}),
  };
}

const OUTLINE: TranscriptTurnOutline[] = [
  {
    turnIndex: 0,
    promptEventId: 'u0',
    startSeq: 100,
    endSeq: 199,
    estimatedHeightPx: 200,
    promptLines: 1,
    replyLines: 2,
    label: 'Turn 0',
  },
  {
    turnIndex: 1,
    promptEventId: 'u1',
    startSeq: 200,
    endSeq: 299,
    estimatedHeightPx: 240,
    promptLines: 1,
    replyLines: 3,
    label: 'Turn 1',
  },
  {
    turnIndex: 2,
    promptEventId: 'u2',
    startSeq: 300,
    endSeq: 399,
    estimatedHeightPx: 260,
    promptLines: 1,
    replyLines: 4,
    label: 'Turn 2',
  },
  {
    turnIndex: 3,
    promptEventId: 'u3',
    startSeq: 400,
    endSeq: 499,
    estimatedHeightPx: 220,
    promptLines: 1,
    replyLines: 2,
    label: 'Turn 3',
  },
];

test('outlined tail splitter isolates only the last turn and preserves tail reference when earlier slices hydrate', () => {
  const split = createOutlinedTailSplitter();
  const tailEvents = [makeEvent('u3', 400, 'Turn 3', 'user'), makeEvent('a3', 410, 'Reply 3')];
  const initialHistory: SessionTurnHistory = {
    outline: OUTLINE,
    loadedRanges: [{ start: 3, end: 3 }],
    hydrationVersion: 1,
  };

  const first = split(tailEvents, undefined, initialHistory);
  assert.deepEqual(
    first.tailTranscript.map((e) => e.id),
    ['u3', 'a3'],
  );
  assert.deepEqual(first.tailRange, { start: 3, end: 3 });

  // Hydrating turn 2 (contiguous with turn 3!) must still keep the exact tail array reference.
  const withTurn2 = [
    makeEvent('u2', 300, 'Turn 2', 'user'),
    makeEvent('a2', 310, 'Reply 2'),
    ...tailEvents,
  ];
  const hydratedHistory: SessionTurnHistory = {
    outline: OUTLINE,
    loadedRanges: [{ start: 2, end: 3 }],
    hydrationVersion: 2,
  };
  const second = split(withTurn2, undefined, hydratedHistory);
  assert.deepEqual(
    second.tailTranscript.map((e) => e.id),
    ['u3', 'a3'],
  );
  // Second pass once cachedTail is established on a prefixed transcript returns the identical reference.
  const withTurn0And2 = [
    makeEvent('u0', 100, 'Turn 0', 'user'),
    makeEvent('a0', 110, 'Reply 0'),
    ...withTurn2,
  ];
  const third = split(withTurn0And2, undefined, {
    outline: OUTLINE,
    loadedRanges: [
      { start: 0, end: 0 },
      { start: 2, end: 3 },
    ],
    hydrationVersion: 3,
  });
  assert.strictEqual(third.tailTranscript, second.tailTranscript);

  // Live unsynced event (no seq) stays inside the tail and reports an incremental append.
  const liveEvent = makeEvent('live-4', undefined, 'Streaming...');
  const fourth = split(
    [...withTurn0And2, liveEvent],
    {
      kind: 'append',
      revision: 1,
      baseRevision: 0,
      previousLength: withTurn0And2.length,
      firstChangedIndex: withTurn0And2.length,
    },
    {
      outline: OUTLINE,
      loadedRanges: [
        { start: 0, end: 0 },
        { start: 2, end: 3 },
      ],
      hydrationVersion: 3,
    },
  );
  assert.deepEqual(
    fourth.tailTranscript.map((e) => e.id),
    ['u3', 'a3', 'live-4'],
  );
  assert.equal(fourth.tailMutation?.kind, 'append');
  assert.equal(fourth.tailMutation?.firstChangedIndex, 2);
});

test('outlined feed composer renders skeletons for unloaded gaps and preserves adjacent item identities on slice hydration', () => {
  const compose = createOutlinedFeedComposer();
  const tailFeedItems: FeedItem[] = [
    { type: 'message', key: 'u3', event: makeEvent('u3', 400, 'Turn 3', 'user') },
    { type: 'message', key: 'a3', event: makeEvent('a3', 410, 'Reply 3') },
  ];
  const baseTranscript = [makeEvent('u3', 400, 'Turn 3', 'user'), makeEvent('a3', 410, 'Reply 3')];

  const initial = compose({
    conversationKey: 'app-1:primary',
    turnHistory: {
      outline: OUTLINE,
      loadedRanges: [{ start: 3, end: 3 }],
      hydrationVersion: 1,
    },
    visibleTranscript: baseTranscript,
    tailFeedItems,
    tailUpdateKind: 'full',
    tailRebuiltFromIndex: 0,
    options: {},
  });

  assert.deepEqual(
    initial.items.map((i) => i.key),
    ['turn-skeleton:u0', 'turn-skeleton:u1', 'turn-skeleton:u2', 'u3', 'a3'],
  );

  // Hydrate turn 1 in the middle without loading turn 0 or turn 2.
  const hydratedTranscript = [
    makeEvent('u1', 200, 'Turn 1', 'user'),
    makeEvent('a1', 210, 'Reply 1'),
    ...baseTranscript,
  ];
  const afterSlice = compose({
    conversationKey: 'app-1:primary',
    turnHistory: {
      outline: OUTLINE,
      loadedRanges: [
        { start: 1, end: 1 },
        { start: 3, end: 3 },
      ],
      hydrationVersion: 2,
    },
    visibleTranscript: hydratedTranscript,
    tailFeedItems,
    tailUpdateKind: 'full',
    tailRebuiltFromIndex: 0,
    options: {},
  });

  assert.deepEqual(
    afterSlice.items.map((i) => i.key),
    ['turn-skeleton:u0', 'u1', 'a1', 'turn-skeleton:u2', 'u3', 'a3'],
  );
  // Unchanged skeletons and tail items retain exact object identity.
  assert.strictEqual(afterSlice.items[0], initial.items[0]);
  assert.strictEqual(afterSlice.items[3], initial.items[2]);
  assert.strictEqual(afterSlice.items[4], tailFeedItems[0]);

  // Hydrating turn 0 reuses the cached turn 1 projection without rebuilding it.
  const afterTurn0 = compose({
    conversationKey: 'app-1:primary',
    turnHistory: {
      outline: OUTLINE,
      loadedRanges: [
        { start: 0, end: 1 },
        { start: 3, end: 3 },
      ],
      hydrationVersion: 3,
    },
    visibleTranscript: [
      makeEvent('u0', 100, 'Turn 0', 'user'),
      makeEvent('a0', 110, 'Reply 0'),
      ...hydratedTranscript,
    ],
    tailFeedItems,
    tailUpdateKind: 'full',
    tailRebuiltFromIndex: 0,
    options: {},
  });
  assert.strictEqual(afterTurn0.items[2], afterSlice.items[1]);
  assert.strictEqual(afterTurn0.items[3], afterSlice.items[2]);
});

test('turn range helpers coalesce adjacent slices and bound unloaded slice selection', () => {
  const merged = mergeTurnRanges(
    [
      { start: 0, end: 2 },
      { start: 8, end: 10 },
    ],
    { start: 3, end: 7 },
  );
  assert.deepEqual(merged, [{ start: 0, end: 10 }]);

  // Target around turn 5 avoids already-loaded [0..2] and [10..15] and in-flight [7..8].
  const slice = nextUnloadedTurnSlice({
    outlineLength: 16,
    loadedRanges: [
      { start: 0, end: 2 },
      { start: 10, end: 15 },
    ],
    inFlightRanges: [{ start: 7, end: 8 }],
    target: { start: 4, end: 6 },
    padBefore: 2,
    padAfter: 2,
    maxTurns: 6,
  });
  assert.deepEqual(slice, { start: 3, end: 6 });

  // Fully covered target returns null instead of issuing redundant requests.
  assert.equal(
    nextUnloadedTurnSlice({
      outlineLength: 16,
      loadedRanges: [{ start: 0, end: 15 }],
      inFlightRanges: [],
      target: { start: 4, end: 6 },
    }),
    null,
  );

  // Unsorted inFlightRanges and covered turns inside target are never spanned over.
  assert.deepEqual(
    nextUnloadedTurnSlice({
      outlineLength: 16,
      loadedRanges: [{ start: 3, end: 3 }],
      inFlightRanges: [
        { start: 8, end: 9 },
        { start: 0, end: 0 },
      ],
      target: { start: 1, end: 5 },
      padBefore: 2,
      padAfter: 2,
      maxTurns: 6,
    }),
    { start: 1, end: 2 },
  );
});

test('the tail still starts at its prompt when an older slice moves a live note to where it was', () => {
  const split = createOutlinedTailSplitter();
  // Turn 2 ran live before its history was read, so its note has no seq.
  const loaded = [
    makeEvent('u2', 300, 'Turn 2', 'user'),
    makeEvent('note-2', undefined, 'Live note'),
    makeEvent('a2', 310, 'Reply 2'),
    makeEvent('u3', 400, 'Turn 3', 'user'),
    makeEvent('a3', 410, 'Reply 3'),
  ];
  split(loaded, undefined, {
    outline: OUTLINE,
    loadedRanges: [{ start: 2, end: 3 }],
    hydrationVersion: 1,
  });
  const older = [makeEvent('u1', 200, 'Turn 1', 'user'), makeEvent('a1', 210, 'Reply 1')];
  const { tailTranscript } = split([...older, ...loaded], undefined, {
    outline: OUTLINE,
    loadedRanges: [{ start: 1, end: 3 }],
    hydrationVersion: 2,
  });
  assert.deepEqual(
    tailTranscript.map((ev) => ev.id),
    ['u3', 'a3'],
  );
});

test('a row replaced in the middle of the tail is shown, not the one it replaced', () => {
  const split = createOutlinedTailSplitter();
  const history: SessionTurnHistory = {
    outline: OUTLINE,
    loadedRanges: [{ start: 2, end: 3 }],
    hydrationVersion: 1,
  };
  const rows = [
    makeEvent('u2', 300, 'Turn 2', 'user'),
    makeEvent('u3', 400, 'Turn 3', 'user'),
    makeEvent('a3', 410, 'Half'),
    makeEvent('b3', 420, 'Reply 3'),
  ];
  const before = split(rows, undefined, history);
  const grown = makeEvent('a3', 410, 'Half and the rest');
  const after = split(
    rows.with(2, grown),
    { kind: 'append', revision: 1, baseRevision: 0, previousLength: 4, firstChangedIndex: 2 },
    history,
  );
  assert.notEqual(after.tailTranscript, before.tailTranscript);
  assert.equal(after.tailTranscript.at(1), grown);
  assert.equal(after.tailMutation?.firstChangedIndex, 1);
});

test('outlined composer preserves unsequenced events, omits empty hydrated turns, and prunes evicted turns', () => {
  const compose = createOutlinedFeedComposer();
  const split = createOutlinedTailSplitter();

  // Unsequenced events before and inside turn 0 are kept rather than dropped.
  const preUnseq = makeEvent('pre-note', undefined, 'Leading note');
  const u0 = makeEvent('u0', 100, 'Turn 0', 'user');
  const midUnseq = makeEvent('mid-note', undefined, 'Inline unsequenced note');
  const a0 = makeEvent('a0', 110, 'Reply 0');
  const hiddenChildOnly: TranscriptEvent = {
    id: 'child-hidden',
    appSessionId: 'app-1',
    sourceSessionId: 'worker-1',
    role: 'worker',
    ts: 210,
    seq: 210,
    kind: 'text',
    text: 'Hidden worker message',
  };
  const u1 = makeEvent('u1', 200, 'Turn 1', 'user');
  const a1 = makeEvent('a1', 220, 'Reply 1');
  const u3 = makeEvent('u3', 400, 'Turn 3', 'user');
  const tailFeedItems: FeedItem[] = [{ type: 'message', key: 'u3', event: u3 }];

  const withUnseq = compose({
    conversationKey: 'app-1:primary',
    turnHistory: {
      outline: OUTLINE,
      loadedRanges: [
        { start: 0, end: 1 },
        { start: 3, end: 3 },
      ],
      hydrationVersion: 1,
    },
    visibleTranscript: [preUnseq, u0, midUnseq, a0, hiddenChildOnly, u3],
    tailFeedItems,
    tailUpdateKind: 'full',
    tailRebuiltFromIndex: 0,
    options: {},
  });
  const keys = withUnseq.items.map((item) => item.key);
  assert.ok(keys.includes('pre-note'), 'leading unsequenced event must be rendered');
  assert.ok(keys.includes('mid-note'), 'interior unsequenced event must be rendered');
  assert.ok(
    !keys.includes('turn-skeleton:u1'),
    'hydrated turn with zero visible primary items must not revert to a skeleton',
  );

  // Tail splitter still surfaces live trailing events when the last outline turn is unloaded.
  const liveEvent = makeEvent('live-tail', undefined, 'Live streaming');
  const liveSplit = split([u0, a0, liveEvent], undefined, {
    outline: OUTLINE,
    loadedRanges: [{ start: 0, end: 0 }],
    hydrationVersion: 2,
  });
  assert.deepEqual(
    liveSplit.tailTranscript.map((ev) => ev.id),
    ['live-tail'],
  );

  // Evicting turn 1 prunes its cached projection; switching away clears all cached turns.
  const hydratedTurn1 = compose({
    conversationKey: 'app-1:primary',
    turnHistory: {
      outline: OUTLINE,
      loadedRanges: [
        { start: 1, end: 1 },
        { start: 3, end: 3 },
      ],
      hydrationVersion: 3,
    },
    visibleTranscript: [u1, a1, u3],
    tailFeedItems,
    tailUpdateKind: 'full',
    tailRebuiltFromIndex: 0,
    options: {},
  });
  const cachedU1Before = hydratedTurn1.items.find((item) => item.key === 'u1');
  assert.ok(cachedU1Before);

  compose({
    conversationKey: 'app-1:primary',
    turnHistory: {
      outline: OUTLINE,
      loadedRanges: [{ start: 3, end: 3 }],
      hydrationVersion: 4,
    },
    visibleTranscript: [u3],
    tailFeedItems,
    tailUpdateKind: 'full',
    tailRebuiltFromIndex: 0,
    options: {},
  });

  const rehydratedTurn1 = compose({
    conversationKey: 'app-1:primary',
    turnHistory: {
      outline: OUTLINE,
      loadedRanges: [
        { start: 1, end: 1 },
        { start: 3, end: 3 },
      ],
      hydrationVersion: 5,
    },
    visibleTranscript: [u1, a1, u3],
    tailFeedItems,
    tailUpdateKind: 'full',
    tailRebuiltFromIndex: 0,
    options: {},
  });
  const rebuiltU1 = rehydratedTurn1.items.find((item) => item.key === 'u1');
  assert.ok(rebuiltU1);
  assert.notStrictEqual(rebuiltU1, cachedU1Before, 'evicted turn must be pruned from turnCache');

  // Switching to a chat without an outline clears turnCache too.
  compose({
    conversationKey: 'app-2:primary',
    turnHistory: undefined,
    visibleTranscript: [],
    tailFeedItems: [],
    tailUpdateKind: 'full',
    tailRebuiltFromIndex: 0,
    options: {},
  });
  const afterSwitchBack = compose({
    conversationKey: 'app-1:primary',
    turnHistory: {
      outline: OUTLINE,
      loadedRanges: [
        { start: 1, end: 1 },
        { start: 3, end: 3 },
      ],
      hydrationVersion: 5,
    },
    visibleTranscript: [u1, a1, u3],
    tailFeedItems,
    tailUpdateKind: 'full',
    tailRebuiltFromIndex: 0,
    options: {},
  });
  const rebuiltAfterSwitch = afterSwitchBack.items.find((item) => item.key === 'u1');
  assert.notStrictEqual(rebuiltAfterSwitch, rebuiltU1);
});
