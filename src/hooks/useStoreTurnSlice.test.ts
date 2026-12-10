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
