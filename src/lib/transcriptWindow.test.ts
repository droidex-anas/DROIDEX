import test from 'node:test';
import assert from 'node:assert/strict';
import { ingestTranscriptEvents } from './transcriptIngestion';
import type { TranscriptEvent } from '@droidex/protocol';
import {
  estimateRetainedPayloadCost,
  estimateTranscriptCost,
  releaseChildTranscriptWindow,
  releaseTranscriptWindow,
  type TranscriptWindowPolicy,
} from './transcriptWindow';
import { textEvent } from '../test/textEvent';

const event = (id: string, overrides: Partial<TranscriptEvent> = {}) =>
  textEvent(id, {
    appSessionId: 'session-1',
    ts: Number(id.replace(/\D/g, '')) || 0,
    ...overrides,
  });

const TEST_POLICY: TranscriptWindowPolicy = {
  highWaterCost: 2_000,
  highWaterEvents: 10,
  targetCost: 1_000,
  targetEvents: 6,
  minimumEvents: 3,
  boundaryScanEvents: 3,
};

test('a transcript under its high-water marks keeps the same array identity', () => {
  const events = [event('1'), event('2')];
  const estimatedCost = estimateTranscriptCost(events);
  const result = releaseTranscriptWindow(events, estimatedCost, TEST_POLICY);

  assert.equal(result.events, events);
  assert.equal(result.estimatedCost, estimatedCost);
  assert.equal(result.released, false);
});

test('one indivisible oversized event is never truncated or partially retained', () => {
  const events = [event('1', { text: 'x'.repeat(10_000) })];
  const result = releaseTranscriptWindow(events, estimateTranscriptCost(events), TEST_POLICY);

  assert.equal(result.released, false);
  assert.equal(result.events, events);
  assert.equal(result.events[0]?.text?.length, 10_000);
});

test('child release trims only one logical child and preserves parent and sibling rows', () => {
  const primary = [event('primary-1'), event('primary-2')];
  const sibling = [
    event('sibling-1', { sourceSessionId: 'child-b', role: 'validator' }),
    event('sibling-2', { sourceSessionId: 'child-b', role: 'validator' }),
  ];
  const child = Array.from({ length: 14 }, (_, index) =>
    event(`child-${index}`, {
      sourceSessionId: 'child-a',
      role: 'worker',
      ...(index === 8 ? { author: 'user' as const, text: 'new child turn' } : {}),
    }),
  );
  const transcript = [primary[0], child[0], sibling[0], ...child.slice(1), primary[1], sibling[1]];

  const result = releaseChildTranscriptWindow(transcript, 'child-a', {
    ...TEST_POLICY,
    highWaterCost: 4_000,
  });

  assert.equal(result.released, true);
  assert.deepEqual(
    result.events.filter((item) => item.sourceSessionId === 'primary').map((item) => item.id),
    primary.map((item) => item.id),
  );
  assert.deepEqual(
    result.events.filter((item) => item.sourceSessionId === 'child-b').map((item) => item.id),
    sibling.map((item) => item.id),
  );
  assert.equal(
    result.events.filter((item) => item.sourceSessionId === 'child-a')[0]?.id,
    'child-8',
  );
  assert.equal(result.events.at(-1)?.id, 'sibling-2');
});

test('streamed text accounting matches full estimates across Unicode and metadata changes', () => {
  for (const initial of [
    event('initial'),
    event('initial', { text: undefined, endTs: undefined }),
  ]) {
    const shared = { payload: 'unchanged nested metadata' };
    let events: TranscriptEvent[] = [
      { ...initial, author: undefined, toolArgs: { first: shared, second: shared } },
    ];
    let cost = estimateTranscriptCost(events);
    for (const [index, text] of [
      '😀漢字',
      '\ud83d',
      '\ude00',
      '\ud83d',
      'ascii',
      '\ude00',
    ].entries()) {
      const next = ingestTranscriptEvents(events, cost, [
        event(`delta-${index}`, { text, ts: index + 10 }),
      ]);
      assert.equal(next.estimatedCost, estimateRetainedPayloadCost(Array.from(next.events)));
      assert.equal(next.events[0].endTs, index + 10);
      events = next.events;
      cost = next.estimatedCost;
    }
  }
  const withoutText = event('missing');
  delete withoutText.text;
  const next = ingestTranscriptEvents([withoutText], estimateTranscriptCost([withoutText]), [
    event('delta', { text: '漢' }),
  ]);
  assert.equal(next.estimatedCost, estimateRetainedPayloadCost(Array.from(next.events)));
});
