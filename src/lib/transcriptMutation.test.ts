import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateTranscriptMutationBatch,
  aggregateTranscriptMutations,
  detectPureTranscriptPrepend,
  observeTranscriptMutationChanges,
  type TranscriptMutation,
} from './transcriptMutation';

const reference = (id: string) => ({ id });

/** The append or reset at `revision`, one step after its base revision. */
function mutation(
  kind: 'append' | 'reset',
  revision: number,
  previousLength: number,
  firstChangedIndex: number,
): TranscriptMutation {
  return { revision, baseRevision: revision - 1, kind, previousLength, firstChangedIndex };
}

test('prepend detection rejects replacement, removal, and cloned retained entries', () => {
  const first = reference('a');
  const second = reference('b');

  assert.equal(detectPureTranscriptPrepend([first, second], [reference('x'), second]), undefined);
  assert.equal(detectPureTranscriptPrepend([first, second], [first]), undefined);
  assert.equal(
    detectPureTranscriptPrepend([first, second], [reference('older'), { ...first }, second]),
    undefined,
  );
});

test('aggregation conservatively resets for an explicit reset or revision gap', () => {
  const explicitReset: TranscriptMutation[] = [
    mutation('append', 5, 8, 8),
    mutation('reset', 6, 9, 3),
  ];
  const lateAppend = mutation('append', 8, 3, 3);
  const revisionGap: TranscriptMutation[] = [lateAppend, mutation('append', 10, 4, 4)];

  assert.deepEqual(aggregateTranscriptMutations(4, explicitReset), {
    revision: 6,
    baseRevision: 4,
    kind: 'reset',
    previousLength: 8,
    firstChangedIndex: 0,
  });
  assert.deepEqual(aggregateTranscriptMutations(7, revisionGap), {
    revision: 10,
    baseRevision: 7,
    kind: 'reset',
    previousLength: 3,
    firstChangedIndex: 0,
  });
  const gapped = aggregateTranscriptMutations(6, [lateAppend]);
  assert.ok(gapped);
  assert.equal(gapped.kind, 'reset');
});

test('batch aggregation combines multiple sessions and preserves no-op map identity', () => {
  const sessionAStart = mutation('append', 10, 4, 4);
  const sessionAFirst = mutation('append', 11, 5, 4);
  const sessionAFinal = mutation('append', 12, 6, 6);
  const sessionBStart = mutation('append', 20, 2, 2);
  const sessionBFinal = mutation('reset', 21, 2, 0);
  const unchanged = mutation('append', 2, 1, 1);
  const batchStart = {
    'session-a': sessionAStart,
    'session-b': sessionBStart,
    unchanged,
  };
  const final = {
    'session-a': sessionAFinal,
    'session-b': sessionBFinal,
    unchanged,
  };
  const records = new Map([
    ['session-a', [sessionAFirst, sessionAFinal]],
    ['session-b', [sessionBFinal]],
  ]);

  const result = aggregateTranscriptMutationBatch(batchStart, final, records);

  assert.notEqual(result, final);
  assert.equal(result.unchanged, unchanged);
  assert.deepEqual(result['session-a'], {
    revision: 12,
    baseRevision: 10,
    kind: 'append',
    previousLength: 5,
    firstChangedIndex: 4,
  });
  assert.deepEqual(result['session-b'], mutation('reset', 21, 2, 0));
  assert.equal(aggregateTranscriptMutationBatch(batchStart, final, new Map()), final);
});

test('batch aggregation keeps recreated sessions on their restarted revision lineage', () => {
  const previous = mutation('append', 9, 7, 7);
  const restarted = mutation('append', 1, 0, 0);
  const batchStart = { 'session-a': previous };
  const recreated = { 'session-a': restarted };
  const records = new Map<string, TranscriptMutation[]>();

  observeTranscriptMutationChanges(records, batchStart, {});
  observeTranscriptMutationChanges(records, {}, recreated);

  const restartedReset = mutation('reset', 1, 0, 0);
  assert.deepEqual(aggregateTranscriptMutationBatch(batchStart, recreated, records), {
    'session-a': restartedReset,
  });
  // The same lineage holds after the batch record was pruned.
  assert.deepEqual(aggregateTranscriptMutations(9, [restarted]), restartedReset);
});
