import assert from 'node:assert/strict';
import test from 'node:test';

import { BridgeEventBatcher, type BridgeEventBatchMetadata } from './bridgeEventBatcher.js';
import type {
  ContextStatsSnapshot,
  ServerEvent,
  ServerEventBatch,
  SessionSummary,
  TranscriptEvent,
} from '@droidex/protocol';
import { sessionSummary } from './testing/sessionSummaryFixture.js';

interface BatcherHarness {
  batcher: BridgeEventBatcher<object>;
  batches: Array<{ batch: ServerEventBatch; metadata: BridgeEventBatchMetadata }>;
  advance(ms: number): void;
}

function createHarness(): BatcherHarness {
  const batches: BatcherHarness['batches'] = [];
  let now = 100;
  const batcher = new BridgeEventBatcher<object>({
    generation: 'generation-test',
    sendBatch: (batch, metadata, data) => {
      assert.deepEqual(JSON.parse(data), JSON.parse(JSON.stringify(batch)));
      batches.push({ batch, metadata });
    },
    now: () => now,
    // The window never elapses on its own: each test flushes.
    schedule: () => ({}),
    cancel: () => undefined,
  });
  return {
    batcher,
    batches,
    advance(ms) {
      now += ms;
    },
  };
}

function transcript(sourceSessionId: string, text: string): TranscriptEvent {
  return {
    id: `${sourceSessionId}-${text}`,
    appSessionId: 'app',
    sourceSessionId,
    role: sourceSessionId === 'app' ? 'primary' : 'worker',
    ts: 1,
    kind: 'text',
    text,
  };
}

function appended(sourceSessionId: string, text: string): ServerEvent {
  return { type: 'event.appended', event: transcript(sourceSessionId, text) };
}

function runningSummary(appSessionId: string, streaming = true): SessionSummary {
  return sessionSummary({ appSessionId, phase: 'running', streaming });
}

function contextStats(used: number): ContextStatsSnapshot {
  return {
    used,
    remaining: 100 - used,
    limit: 100,
    accuracy: 'exact',
    updatedAt: '2026-08-20T00:00:00.000Z',
  };
}

function context(appSessionId: string, sourceSessionId: string, used: number): ServerEvent {
  return {
    type: 'context.updated',
    appSessionId,
    sourceSessionId,
    stats: contextStats(used),
  };
}

test('replaceable telemetry collapses to its latest ordered occurrence', () => {
  const harness = createHarness();
  harness.batcher.enqueue(context('app', 'child-a', 1));
  harness.batcher.enqueue({ type: 'session.updated', session: runningSummary('app') });
  harness.batcher.enqueue(context('app', 'child-a', 2));
  harness.batcher.enqueue({ type: 'session.updated', session: runningSummary('app') });
  harness.batcher.flush();

  const delivered = required(harness.batches[0], 'missing delivered batch');
  assert.equal(delivered.metadata.logicalEvents, 4);
  assert.equal(delivered.metadata.deliveredEvents, 2);
  assert.deepEqual(
    delivered.batch.events.map((entry) => [entry.event.type, entry.seq]),
    [
      ['context.updated', 3],
      ['session.updated', 4],
    ],
  );
  const first = required(delivered.batch.events[0], 'missing first event').event;
  if (first.type !== 'context.updated') throw new Error(`unexpected ${first.type}`);
  assert.equal(first.stats.used, 2);
});

test('a non-replaceable event is a telemetry collapse barrier', () => {
  const harness = createHarness();
  harness.batcher.enqueue(context('app', 'child-a', 1));
  harness.batcher.enqueue(appended('child-b', 'middle'));
  harness.batcher.enqueue(context('app', 'child-a', 2));
  harness.batcher.flush();

  const delivered = required(harness.batches[0], 'missing delivered batch');
  assert.deepEqual(
    delivered.batch.events.map((entry) => entry.event.type),
    ['context.updated', 'event.appended', 'context.updated'],
  );
});

test('priority events flush queued work before their immediate batch', () => {
  const harness = createHarness();
  harness.batcher.enqueue(appended('child-a', 'before'));
  harness.advance(5);
  harness.batcher.enqueue({
    type: 'approval.requested',
    request: {
      appSessionId: 'app',
      requestId: 'approval',
      kind: 'exec',
      canAlwaysAllow: true,
      title: 'Run command',
      detail: 'npm test',
      raw: {},
    },
  });

  assert.equal(harness.batches.length, 2);
  assert.deepEqual(
    harness.batches.map(({ batch }) => [batch.firstSeq, batch.lastSeq]),
    [
      [1, 1],
      [2, 2],
    ],
  );
  assert.equal(harness.batches[0]?.metadata.queueDelayMs, 5);
  assert.equal(harness.batches[1]?.metadata.immediate, true);
  assert.equal(harness.batches[1]?.batch.events[0]?.event.type, 'approval.requested');
});

function required<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new Error(message);
  return value;
}
