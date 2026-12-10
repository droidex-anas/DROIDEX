import test from 'node:test';
import assert from 'node:assert/strict';
import type { TranscriptEvent, TranscriptTurnOutline } from '@droidex/protocol';
import { reducer, initialState, type AppState } from './useStore';
import { textEvent } from '../test/textEvent';

const ev = (id: string, ts: number, text: string, seq: number): TranscriptEvent => ({
  ...textEvent(id, { appSessionId: 'm1', ts, text }),
  seq,
});

const userEv = (id: string, ts: number, text: string, seq: number): TranscriptEvent => ({
  ...textEvent(id, { appSessionId: 'm1', sourceSessionId: 'user', ts, text, author: 'user' }),
  seq,
});

test('random-access turn slices merge in seq order, track disjoint loaded ranges, and preserve outline identity on reload', () => {
  const outline: TranscriptTurnOutline[] = [
    {
      turnIndex: 0,
      promptEventId: 'u0',
      startSeq: 100,
      endSeq: 199,
      estimatedHeightPx: 180,
      promptLines: 1,
      replyLines: 2,
      label: 'P0',
    },
    {
      turnIndex: 1,
      promptEventId: 'u1',
      startSeq: 200,
      endSeq: 299,
      estimatedHeightPx: 180,
      promptLines: 1,
      replyLines: 2,
      label: 'P1',
    },
    {
      turnIndex: 2,
      promptEventId: 'u2',
      startSeq: 300,
      endSeq: 399,
      estimatedHeightPx: 180,
      promptLines: 1,
      replyLines: 2,
      label: 'P2',
    },
    {
      turnIndex: 3,
      promptEventId: 'u3',
      startSeq: 400,
      endSeq: 499,
      estimatedHeightPx: 180,
      promptLines: 1,
      replyLines: 2,
      label: 'P3',
    },
  ];

  // Initial paged restore loads only the tail turn (turn 3) with the full outline.
  const paged = reducer(initialState as unknown as AppState, {
    type: 'SESSION_HISTORY',
    appSessionId: 'm1',
    progress: [],
    transcripts: [userEv('u3', 40, 'P3', 400), ev('a3', 41, 'A3', 410)],
    mode: 'replace',
    hasMore: true,
    olderCursor: 'v2:0:6:0',
    turnOutline: outline,
  });

  assert.equal(paged.historyTurnOutline.m1?.outline, outline);
  assert.deepEqual(paged.historyTurnOutline.m1?.loadedRanges, [{ start: 3, end: 3 }]);
  assert.equal(paged.sessionRestore.m1?.status, 'paged');

  // Hydrate turn 0 directly via mode: 'slice' without touching turns 1..2.
  const sliced = reducer(paged, {
    type: 'SESSION_HISTORY',
    appSessionId: 'm1',
    progress: [],
    transcripts: [userEv('u0', 10, 'P0', 100), ev('a0', 11, 'A0', 110)],
    mode: 'slice',
    hasMore: true,
    turnRange: { start: 0, end: 0 },
  });

  assert.deepEqual(
    sliced.transcripts.m1.map((event) => event.id),
    ['u0', 'a0', 'u3', 'a3'],
  );
  assert.deepEqual(sliced.historyTurnOutline.m1?.loadedRanges, [
    { start: 0, end: 0 },
    { start: 3, end: 3 },
  ]);
  assert.equal(sliced.historyTurnOutline.m1?.outline, outline);
  assert.equal(sliced.sessionRestore.m1?.status, 'paged');

  // Re-delivering an equivalent fresh outline array on reload keeps the prior outline reference.
  const clonedOutline = outline.map((entry) => ({ ...entry }));
  const reloaded = reducer(sliced, {
    type: 'SESSION_HISTORY',
    appSessionId: 'm1',
    progress: [],
    transcripts: [userEv('u3', 40, 'P3', 400), ev('a3', 41, 'A3', 410)],
    mode: 'replace',
    hasMore: true,
    olderCursor: 'v2:0:6:0',
    turnOutline: clonedOutline,
  });
  assert.strictEqual(reloaded.historyTurnOutline.m1?.outline, outline);
});

test('stale or mismatched slices are rejected, slice errors preserve sessionRestore, and empty replace preserves outline', () => {
  const outline: TranscriptTurnOutline[] = [
    {
      turnIndex: 0,
      promptEventId: 'u0',
      startSeq: 100,
      endSeq: 199,
      estimatedHeightPx: 180,
      promptLines: 1,
      replyLines: 2,
      label: 'P0',
    },
    {
      turnIndex: 1,
      promptEventId: 'u1',
      startSeq: 200,
      endSeq: 299,
      estimatedHeightPx: 180,
      promptLines: 1,
      replyLines: 2,
      label: 'P1',
    },
  ];
  const paged = reducer(initialState as unknown as AppState, {
    type: 'SESSION_HISTORY',
    appSessionId: 'm1',
    progress: [],
    transcripts: [userEv('u1', 20, 'P1', 200), ev('a1', 21, 'A1', 210)],
    mode: 'replace',
    hasMore: true,
    olderCursor: 'v2:0:2:0',
    turnOutline: outline,
  });

  // Out-of-bounds slice is rejected without mutating transcript or loadedRanges,
  // and marks the outline stale so the loader refreshes it.
  const outOfBounds = reducer(paged, {
    type: 'SESSION_HISTORY',
    appSessionId: 'm1',
    progress: [],
    transcripts: [userEv('u0', 10, 'P0', 100)],
    mode: 'slice',
    turnRange: { start: 0, end: 5 },
  });
  assert.strictEqual(outOfBounds.transcripts.m1, paged.transcripts.m1);
  assert.deepEqual(
    outOfBounds.historyTurnOutline.m1?.loadedRanges,
    paged.historyTurnOutline.m1?.loadedRanges,
  );
  assert.equal(outOfBounds.historyTurnOutline.m1?.staleOutlineSeq, 1);

  // Stale slice whose prompt id does not match outline[0].promptEventId is rejected.
  const mismatched = reducer(paged, {
    type: 'SESSION_HISTORY',
    appSessionId: 'm1',
    progress: [],
    transcripts: [userEv('u-wrong', 10, 'Wrong', 100), ev('a-wrong', 11, 'A', 110)],
    mode: 'slice',
    turnRange: { start: 0, end: 0 },
  });
  assert.strictEqual(mismatched.transcripts.m1, paged.transcripts.m1);
  assert.deepEqual(
    mismatched.historyTurnOutline.m1?.loadedRanges,
    paged.historyTurnOutline.m1?.loadedRanges,
  );
  assert.equal(mismatched.historyTurnOutline.m1?.staleOutlineSeq, 1);

  // Slice with matching promptEventId but shifted seq outside outline[0] bounds
  // is rejected and marks the outline stale rather than marking turn 0 loaded.
  const shiftedSeq = reducer(paged, {
    type: 'SESSION_HISTORY',
    appSessionId: 'm1',
    progress: [],
    transcripts: [userEv('u0', 10, 'P0', 500), ev('a0', 11, 'A0', 510)],
    mode: 'slice',
    turnRange: { start: 0, end: 0 },
  });
  assert.strictEqual(shiftedSeq.transcripts.m1, paged.transcripts.m1);
  assert.deepEqual(shiftedSeq.historyTurnOutline.m1?.loadedRanges, [{ start: 1, end: 1 }]);
  assert.equal(shiftedSeq.historyTurnOutline.m1?.staleOutlineSeq, 1);

  // Refreshed replace clears staleOutlineSeq.
  const refreshed = reducer(shiftedSeq, {
    type: 'SESSION_HISTORY',
    appSessionId: 'm1',
    progress: [],
    transcripts: [userEv('u1', 20, 'P1', 200), ev('a1', 21, 'A1', 210)],
    mode: 'replace',
    hasMore: true,
    olderCursor: 'v2:0:2:0',
    turnOutline: outline,
  });
  assert.equal(refreshed.historyTurnOutline.m1?.staleOutlineSeq, undefined);

  // Slice failure records lastFailedSlice without flipping sessionRestore to failed.
  const sliceFailed = reducer(paged, {
    type: 'SESSION_HISTORY_FAILED',
    appSessionId: 'm1',
    message: 'transient io error',
    turnRange: { start: 0, end: 0 },
  });
  assert.equal(sliceFailed.sessionRestore.m1?.status, 'paged');
  assert.deepEqual(sliceFailed.historyTurnOutline.m1?.lastFailedSlice?.turnRange, {
    start: 0,
    end: 0,
  });

  // Empty live-session fallback replace preserves the existing turn outline.
  const emptyReplace = reducer(paged, {
    type: 'SESSION_HISTORY',
    appSessionId: 'm1',
    progress: [],
    transcripts: [],
    mode: 'replace',
  });
  assert.strictEqual(emptyReplace.historyTurnOutline.m1, paged.historyTurnOutline.m1);

  // Outline reload with updated reply metadata replaces the cached outline reference.
  const updatedOutline = [{ ...outline[0], reply: 'Updated reply snippet' }, { ...outline[1] }];
  const metadataUpdated = reducer(paged, {
    type: 'SESSION_HISTORY',
    appSessionId: 'm1',
    progress: [],
    transcripts: [userEv('u1', 20, 'P1', 200), ev('a1', 21, 'A1', 210)],
    mode: 'replace',
    hasMore: true,
    olderCursor: 'v2:0:2:0',
    turnOutline: updatedOutline,
  });
  assert.strictEqual(metadataUpdated.historyTurnOutline.m1?.outline, updatedOutline);

  // Validated slice replaces a stale ID-matched row retained at an older seq after outline refresh.
  const shiftedOutline: TranscriptTurnOutline[] = [
    { ...outline[0], startSeq: 500, endSeq: 599 },
    { ...outline[1], startSeq: 600, endSeq: 699 },
  ];
  const withStaleCopy = reducer(
    reducer(paged, {
      type: 'SESSION_HISTORY',
      appSessionId: 'm1',
      progress: [],
      transcripts: [userEv('u0', 10, 'P0', 100), ev('a0', 11, 'A0', 110)],
      mode: 'slice',
      turnRange: { start: 0, end: 0 },
    }),
    {
      type: 'SESSION_HISTORY',
      appSessionId: 'm1',
      progress: [],
      transcripts: [userEv('u1', 20, 'P1', 600), ev('a1', 21, 'A1', 610)],
      mode: 'replace',
      hasMore: true,
      olderCursor: 'v2:0:2:0',
      turnOutline: shiftedOutline,
    },
  );
  const rehydrated = reducer(withStaleCopy, {
    type: 'SESSION_HISTORY',
    appSessionId: 'm1',
    progress: [],
    transcripts: [userEv('u0', 10, 'P0', 500), ev('a0', 11, 'A0', 510)],
    mode: 'slice',
    turnRange: { start: 0, end: 0 },
  });
  assert.equal(rehydrated.transcripts.m1.find((item) => item.id === 'u0')?.seq, 500);
});

test('hydrating an older turn slice preserves interior unsequenced live events in their original turn', () => {
  const outline: TranscriptTurnOutline[] = [
    {
      turnIndex: 0,
      promptEventId: 'u0',
      startSeq: 100,
      endSeq: 199,
      estimatedHeightPx: 180,
      promptLines: 1,
      replyLines: 2,
      label: 'P0',
    },
    {
      turnIndex: 1,
      promptEventId: 'u1',
      startSeq: 200,
      endSeq: 299,
      estimatedHeightPx: 180,
      promptLines: 1,
      replyLines: 2,
      label: 'P1',
    },
    {
      turnIndex: 2,
      promptEventId: 'u2',
      startSeq: 300,
      endSeq: 399,
      estimatedHeightPx: 180,
      promptLines: 1,
      replyLines: 2,
      label: 'P2',
    },
  ];
  const liveCorrection: TranscriptEvent = {
    id: 'live-correction',
    appSessionId: 'm1',
    sourceSessionId: 'm1',
    role: 'primary',
    ts: 25,
    kind: 'text',
    text: 'Wait, check turn 1 again',
  };
  const liveTail: TranscriptEvent = {
    id: 'live-tail',
    appSessionId: 'm1',
    sourceSessionId: 'm1',
    role: 'primary',
    ts: 40,
    kind: 'text',
    text: 'Streaming newest reply',
  };
  const paged = reducer(initialState as unknown as AppState, {
    type: 'SESSION_HISTORY',
    appSessionId: 'm1',
    progress: [],
    transcripts: [
      userEv('u1', 20, 'P1', 200),
      ev('a1', 21, 'A1', 210),
      liveCorrection,
      userEv('u2', 30, 'P2', 300),
      ev('a2', 31, 'A2', 310),
      liveTail,
    ],
    mode: 'replace',
    hasMore: true,
    olderCursor: 'v2:0:1:0',
    turnOutline: outline,
  });

  const hydrated = reducer(paged, {
    type: 'SESSION_HISTORY',
    appSessionId: 'm1',
    progress: [],
    transcripts: [userEv('u0', 10, 'P0', 100), ev('a0', 11, 'A0', 110)],
    mode: 'slice',
    turnRange: { start: 0, end: 0 },
  });

  assert.deepEqual(
    hydrated.transcripts.m1.map((item) => item.id),
    ['u0', 'a0', 'u1', 'a1', 'live-correction', 'u2', 'a2', 'live-tail'],
  );
});
