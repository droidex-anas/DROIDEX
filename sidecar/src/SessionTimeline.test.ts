import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { loadOpenTranscriptWindow } from './history.js';
import { ProviderTranscriptFile } from './providers/ProviderTranscriptFile.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';
import { createSessionTimelineHarness as createHarness } from './testing/sessionTimelineHarness.js';
import { transcriptDelta as delta } from './testing/transcriptEventFixture.js';

import type {
  ChildSessionSummary,
  ServerEvent,
  SessionHistoryEntry,
  SessionSummary,
  TranscriptEvent,
} from '@droidex/protocol';
import type { SessionTimeline } from './SessionTimeline.js';

function summary(
  appSessionId: string,
  providerSessionId: string,
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  return sessionSummary({
    appSessionId,
    providerSessionId,
    cwd: '/workspace',
    workspaceKind: 'folder',
    ...overrides,
  });
}

function child(
  parentAppSessionId: string,
  childSessionId: string,
  status: ChildSessionSummary['status'],
): ChildSessionSummary {
  return {
    parentAppSessionId,
    childSessionId,
    role: 'worker',
    status,
    modelId: 'model-default',
    transcriptAvailable: true,
    streamFidelity: 'state',
  };
}

type HistoryPage = Extract<ServerEvent, { type: 'session.history' }>;

function historyPage(emitted: ServerEvent[], index = 0): HistoryPage {
  const page = emitted[index];
  if (page?.type !== 'session.history') throw new Error('expected a session.history page');
  return page;
}

type ChildHistoryQuery = Parameters<SessionTimeline['loadChildHistory']>[0];

function childHistoryQuery(overrides: Partial<ChildHistoryQuery> = {}): ChildHistoryQuery {
  return {
    appSessionId: 'app-1',
    childSessionId: 'child-logical',
    childProviderSessionIds: ['child-provider'],
    role: 'worker',
    ...overrides,
  };
}

function transcript(id: string, appSessionId = 'provider-source'): TranscriptEvent {
  return {
    id,
    appSessionId,
    sourceSessionId: appSessionId,
    role: 'primary',
    ts: 1,
    kind: 'text',
    text: id,
  };
}

const TEST_COALESCE_MS = 5;

function historyEntry(providerSessionId: string, modifiedTime: number): SessionHistoryEntry {
  return {
    providerSessionId,
    title: providerSessionId,
    modifiedTime,
    createdTime: 1,
    messageCount: 1,
  };
}

test('streaming text deltas coalesce into one event flushed by the timer', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { emitted, recorded, timeline } = createHarness({
    streamingCoalesceMs: TEST_COALESCE_MS,
  });

  timeline.appendStreaming(delta('a', { text: 'Hel', ts: 10 }));
  timeline.appendStreaming(delta('b', { text: 'lo', ts: 12 }));
  assert.deepEqual(emitted, []);
  assert.deepEqual(recorded, []);

  t.mock.timers.tick(TEST_COALESCE_MS);

  assert.equal(recorded.length, 1);
  assert.deepEqual(recorded[0], delta('a', { text: 'Hello', ts: 10, endTs: 12 }));
  assert.deepEqual(emitted, [{ type: 'event.appended', event: recorded[0] }]);
});

test('timer flush failures stay owned by turn settlement', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { emitted, errors, timeline } = createHarness({
    streamingCoalesceMs: TEST_COALESCE_MS,
    onRecordEvent: () => {
      throw new Error('disk full');
    },
  });

  timeline.appendStreaming(delta('a', { text: 'buffered tail' }));
  t.mock.timers.tick(TEST_COALESCE_MS);

  assert.deepEqual(emitted, []);
  assert.deepEqual(errors, [
    {
      appSessionId: 'app-1',
      message: 'Could not persist streaming transcript: disk full',
      recoverable: true,
    },
  ]);
  assert.doesNotThrow(() => timeline.flushStreamingFor('app-1', 'app-1'));
  await assert.rejects(timeline.settleStreaming('app-1', 'app-1'), /disk full/);
  await assert.doesNotReject(timeline.settleStreaming('app-1', 'app-1'));
});

test('timer flush failures report once through the owning child conversation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { emitted, errors, timeline } = createHarness({
    streamingCoalesceMs: TEST_COALESCE_MS,
    onRecordEvent: () => {
      throw new Error('disk full');
    },
  });

  timeline.appendStreaming(
    delta('a', {
      appSessionId: 'parent-1',
      sourceSessionId: 'child-1',
      role: 'worker',
      text: 'buffered child tail',
    }),
  );
  t.mock.timers.tick(TEST_COALESCE_MS);

  assert.deepEqual(errors, []);
  assert.deepEqual(emitted, [
    {
      type: 'child.error',
      parentAppSessionId: 'parent-1',
      childSessionId: 'child-1',
      operation: 'send',
      requestId: null,
      code: 'child.transcript_persist_failed',
      message: 'Unable to persist buffered child output: disk full',
      recoverable: true,
    },
  ]);
  assert.doesNotThrow(() => timeline.flushStreamingFor('parent-1', 'child-1'));
  await assert.rejects(timeline.settleStreaming('parent-1', 'child-1'), /disk full/);
  assert.equal(emitted.length, 1);
});

test('one child persistence failure does not abort another child append', async () => {
  const { emitted, recorded, timeline } = createHarness({
    streamingCoalesceMs: 1_000,
    onRecordEvent: (event) => {
      if (event.sourceSessionId === 'child-a') throw new Error('child A disk failure');
    },
  });

  timeline.appendStreaming(
    delta('a', {
      appSessionId: 'parent-1',
      sourceSessionId: 'child-a',
      role: 'worker',
    }),
  );
  assert.doesNotThrow(() => {
    timeline.appendStreaming(
      delta('b', {
        appSessionId: 'parent-1',
        sourceSessionId: 'child-b',
        role: 'worker',
      }),
    );
  });
  // A sibling's delta must neither publish nor abort child A's buffered run.
  assert.deepEqual(emitted, []);
  timeline.flushStreamingFor('parent-1', 'child-b');

  assert.deepEqual(
    recorded.map((event) => event.id),
    ['b'],
  );
  assert.deepEqual(emitted, [{ type: 'event.appended', event: recorded[0] }]);
  await assert.rejects(timeline.settleStreaming('parent-1', 'child-a'), /child A disk failure/);
  assert.deepEqual(emitted.slice(1), [
    {
      type: 'child.error',
      parentAppSessionId: 'parent-1',
      childSessionId: 'child-a',
      operation: 'send',
      requestId: null,
      code: 'child.transcript_persist_failed',
      message: 'Unable to persist buffered child output: child A disk failure',
      recoverable: true,
    },
  ]);
  await assert.doesNotReject(timeline.settleStreaming('parent-1', 'child-b'));
});

test('plain append flushes the buffered run first and flush is idempotent', () => {
  const { timeline, trace } = createHarness({ streamingCoalesceMs: 1000 });

  timeline.appendStreaming(delta('buffered'));
  timeline.append(delta('status-line', { kind: 'status', author: 'user' }));
  timeline.flushStreaming();
  timeline.flushStreaming();

  assert.deepEqual(trace, [
    'record:buffered',
    'emit:event.appended',
    'record:status-line',
    'emit:event.appended',
  ]);
});

test('plain restore resolves aliases, records in order, and emits replace telemetry', async () => {
  const restored = [transcript('first'), transcript('second')];
  const childSessions = [child('app-1', 'worker-1', 'running')];
  const calls: unknown[][] = [];
  const stable = summary('app-1', 'provider-current', {
    compactedFromProviderSessionIds: ['provider-old'],
  });
  const harness = createHarness({
    summaries: [stable],
    childSessions,
    loaders: {
      resolveChain: (...args) => {
        calls.push(args);
        return ['provider-old', 'provider-current'];
      },
      transcriptWindow: async (...args) => {
        calls.push(args);
        return { events: restored, olderCursor: 'older-1' };
      },
    },
  });

  await harness.timeline.load('provider-old');

  assert.deepEqual(calls, [
    ['app-1', 'provider-current'],
    [
      'app-1',
      ['provider-old', 'provider-current'],
      { cursor: undefined, includePullRequestUpdates: true },
    ],
  ]);
  assert.deepEqual(
    harness.recorded.map((event) => [event.id, event.appSessionId]),
    [
      ['first', 'app-1'],
      ['second', 'app-1'],
    ],
  );
  assert.deepEqual(harness.trace, ['record:first', 'record:second', 'emit:session.history']);
  const page = historyPage(harness.emitted);
  assert.equal(page.appSessionId, 'app-1');
  assert.equal(page.mode, 'replace');
  assert.equal(page.olderCursor, 'older-1');
  assert.equal(page.loadedCount, 2);
  assert.equal(page.hasMore, true);
  assert.deepEqual(page.childSessions, childSessions);
});

test('history page limits tune only the bounded local transcript window', async () => {
  const calls: unknown[][] = [];
  const harness = createHarness({
    summaries: [summary('app-1', 'provider-1')],
    loaders: {
      resolveChain: () => ['provider-1'],
      transcriptWindow: async (...args) => {
        calls.push(args);
        return { events: [] };
      },
    },
  });

  await harness.timeline.load('app-1', 'cursor-1', 240);
  await harness.timeline.load('app-1', 'cursor-2', 100_000);
  await harness.timeline.tail('app-1', 100_000, true);

  assert.deepEqual(calls, [
    ['app-1', ['provider-1'], { cursor: 'cursor-1', limit: 240 }],
    ['app-1', ['provider-1'], { cursor: 'cursor-2', limit: 1_600 }],
    ['app-1', ['provider-1'], { cursor: undefined, limit: 100_000, fullText: true }],
  ]);
});

test('Mission Control restore preserves progress, child links, cursor, identity, and order', async () => {
  const progress = [{ type: 'feature', timestamp: '2026-07-28T00:00:00.000Z' }];
  const restored = [transcript('mission-first'), transcript('mission-second')];
  const childSessions = [child('mission-app', 'mission-worker', 'running')];
  const calls: unknown[][] = [];
  const harness = createHarness({
    summaries: [summary('mission-app', 'mission-provider', { sessionPurpose: 'mission-control' })],
    childSessions,
    loaders: {
      hydrateMission: async (...args) => {
        calls.push(args);
        return { progress, transcripts: restored, olderCursor: 'mission-older' };
      },
      resolveChain: () => {
        throw new Error('plain restore must not run');
      },
    },
  });

  await harness.timeline.load('mission-provider');

  assert.deepEqual(calls, [['mission-app', { cursor: undefined }]]);
  assert.deepEqual(
    harness.recorded.map((event) => event.id),
    ['mission-first', 'mission-second'],
  );
  const page = historyPage(harness.emitted);
  assert.equal(page.appSessionId, 'mission-app');
  assert.deepEqual(page.progress, progress);
  assert.deepEqual(page.childSessions, childSessions);
  assert.equal(page.olderCursor, 'mission-older');
  assert.equal(page.mode, 'replace');
});

test('older restore prepends transcripts, and failure emits a terminal empty page', async () => {
  const event = transcript('older');
  const loaded = createHarness({
    summaries: [summary('app-1', 'provider-1')],
    childSessions: [child('app-1', 'worker-1', 'running')],
    loaders: {
      resolveChain: () => ['provider-1'],
      transcriptWindow: async (_appSessionId, _chain, options) => {
        assert.deepEqual(options, { cursor: 'cursor-1' });
        return { events: [event], olderCursor: 'cursor-2' };
      },
    },
  });

  await loaded.timeline.load('provider-1', 'cursor-1');

  const page = historyPage(loaded.emitted);
  assert.equal(page.mode, 'prepend');
  assert.deepEqual(page.progress, []);
  assert.equal(page.childSessions, undefined, 'child links belong to the first page only');
  assert.equal(page.olderCursor, 'cursor-2');
  assert.equal(page.loadedCount, 1);
  assert.equal(page.hasMore, true);

  const failing = createHarness({
    summaries: [summary('app-1', 'provider-1')],
    loaders: {
      transcriptWindow: async () => {
        throw new Error('read failed');
      },
    },
  });

  await failing.timeline.load('provider-1', 'cursor-1');

  assert.equal(failing.errors.length, 0);
  assert.equal(failing.emitted.length, 1);
  const terminal = historyPage(failing.emitted);
  assert.equal(terminal.mode, 'prepend');
  assert.deepEqual(terminal.transcripts, []);
  assert.equal(terminal.olderCursor, undefined);
  assert.equal(terminal.hasMore, false);
});

test('history loads serialize per conversation but never block other conversations', async () => {
  // Transcript reads resolve across the threadpool, so a slow first page
  // could overtake the prepend requested after it (reordering one chat's
  // scrollback) or head-of-line block every other session opening behind it.
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  const pending: {
    key: string;
    resolve: (window: { events: TranscriptEvent[]; olderCursor?: string }) => void;
  }[] = [];
  const harness = createHarness({
    summaries: [summary('app-x', 'provider-x'), summary('app-y', 'provider-y')],
    loaders: {
      resolveChain: (appSessionId) => [appSessionId],
      transcriptWindow: (appSessionId, _chain, options) =>
        new Promise((resolve) => {
          pending.push({ key: `${appSessionId}:${options?.cursor ?? 'replace'}`, resolve });
        }),
    },
  });
  const answer = (key: string) => {
    const index = pending.findIndex((entry) => entry.key === key);
    assert.notEqual(index, -1, `expected a pending window for ${key}`);
    pending.splice(index, 1)[0].resolve({ events: [transcript(key)] });
  };

  const replaceX = harness.timeline.load('provider-x');
  const olderX = harness.timeline.load('provider-x', 'cursor-1');
  const replaceY = harness.timeline.load('provider-y');
  await settle();

  // The older page of app-x waits for its own conversation's first load,
  // while app-y's independent load is already reading.
  assert.deepEqual(
    pending.map((entry) => entry.key),
    ['app-x:replace', 'app-y:replace'],
  );

  answer('app-y:replace');
  await replaceY;
  answer('app-x:replace');
  await replaceX;
  // Only once app-x's first page settled does its older page start reading.
  assert.deepEqual(
    pending.map((entry) => entry.key),
    ['app-x:cursor-1'],
  );
  answer('app-x:cursor-1');
  await olderX;

  assert.deepEqual(
    harness.emitted.map((event) =>
      event.type === 'session.history'
        ? `${event.appSessionId}:${event.mode}`
        : `unexpected:${event.type}`,
    ),
    ['app-y:replace', 'app-x:replace', 'app-x:prepend'],
  );
});

test('an open session reads its own transcript before the history index knows the file', async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'droidex-profile-'));
  const previous = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = profile;
  t.after(() => {
    if (previous === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = previous;
    rmSync(profile, { recursive: true, force: true });
  });
  const started = summary('claude-live', 'claude-live', { provider: 'claude' });
  const harness = createHarness({
    summaries: [started],
    liveAppSessionIds: ['claude-live'],
    // The index learns of an open session's file only when the session closes.
    loaders: { resolveChain: () => [], openTranscriptWindow: loadOpenTranscriptWindow },
  });
  const file = new ProviderTranscriptFile('claude-live', () => started);
  harness.timeline.useTranscript('claude-live', file);
  await file.appendPrompt('Port the client.');
  file.append({ ...transcript('reply', 'claude-live'), text: 'Ported it to v3.' });
  // The turn settles and its reply is still being written: the read waits for it.
  void file.flush();

  const tail = await harness.timeline.tail('claude-live', 10);
  assert.deepEqual(
    tail.map((event) => event.text),
    ['Port the client.', 'Ported it to v3.'],
  );
  await harness.timeline.announcePrompt('claude-live', 'Check the next path.', true);
  const steeredTail = await harness.timeline.tail('claude-live', 10);
  assert.equal(steeredTail.at(-1)?.text, 'Check the next path.');
  assert.equal(steeredTail.at(-1)?.steered, true, 'a replayed steer stays inside its turn');

  // The page to now ends with the message still being written, and leaves it open.
  const textUpdate = { messageId: 'next', kind: 'delta' } as const;
  const newest = async () => (await harness.timeline.pageToNow('claude-live')).events.at(-1)?.text;
  for (const text of ['Checking ', 'the '])
    file.append({ ...transcript(text, 'claude-live'), text, textUpdate });
  assert.equal(await newest(), 'Checking the ');
  file.append({ ...transcript('path', 'claude-live'), text: 'path.', textUpdate });
  await file.flush();
  assert.equal(await newest(), 'Checking the path.');
});

test('an open Droid session reads the file its runtime writes before the index knows it', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-droid-live-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const file = join(dir, 'droid-live.jsonl');
  const line = (role: 'user' | 'assistant', id: string, text: string) =>
    JSON.stringify({
      type: 'message',
      id,
      timestamp: new Date(1).toISOString(),
      message: { role, content: [{ type: 'text', text }] },
    });
  writeFileSync(
    file,
    [
      JSON.stringify({ type: 'session_start', id: 'droid-live', cwd: '/workspace', title: 'Live' }),
      line('user', 'prompt', 'Port the client.'),
      line('assistant', 'reply', 'Ported it to v3.'),
    ].join('\n') + '\n',
  );
  const harness = createHarness({
    summaries: [summary('droid-live', 'droid-live')],
    liveAppSessionIds: ['droid-live'],
    loaders: { resolveChain: () => [], openTranscriptWindow: loadOpenTranscriptWindow },
    liveSessionFile: (providerSessionId) => (providerSessionId === 'droid-live' ? file : undefined),
  });

  const tail = await harness.timeline.tail('droid-live', 10);
  assert.deepEqual(
    tail.map((event) => event.text),
    ['Port the client.', 'Ported it to v3.'],
  );
});

test('missing live history emits an authoritative empty replace page', async () => {
  const childSessions = [child('app-live', 'worker-live', 'running')];
  const harness = createHarness({
    summaries: [summary('app-live', 'provider-live')],
    liveAppSessionIds: ['app-live'],
    childSessions,
    loaders: { resolveChain: () => [] },
  });

  await harness.timeline.load('provider-live');

  assert.equal(harness.errors.length, 0);
  const page = historyPage(harness.emitted);
  assert.equal(page.mode, 'replace');
  assert.deepEqual(page.transcripts, []);
  assert.deepEqual(page.childSessions, childSessions);
  assert.equal(page.loadedCount, 0);
  assert.equal(page.hasMore, false);
});

test('non-live failure emits stable recoverable errors and permits retry', async () => {
  let fail = true;
  const harness = createHarness({
    summaries: [summary('stable-app', 'provider-current')],
    loaders: {
      transcriptWindow: async () => {
        if (fail) throw new Error('temporarily unavailable');
        return { events: [transcript('retry-success')] };
      },
    },
  });

  await harness.timeline.load('provider-current');
  assert.equal(harness.emitted[0]?.type, 'session.history.error');
  assert.deepEqual(harness.errors, [
    {
      appSessionId: 'stable-app',
      providerSessionId: 'provider-current',
      message: 'temporarily unavailable',
      recoverable: true,
    },
  ]);

  fail = false;
  await harness.timeline.load('provider-current');
  assert.equal(harness.emitted.at(-1)?.type, 'session.history');
});

test('recording failure prevents a history page after a partial write', async () => {
  const harness = createHarness({
    summaries: [summary('stable-app', 'provider-current')],
    loaders: {
      transcriptWindow: async () => ({
        events: [transcript('recorded-first'), transcript('recording-fails')],
      }),
    },
    onRecordEvent: (event) => {
      if (event.id === 'recording-fails') throw new Error('index unavailable');
    },
  });

  await harness.timeline.load('provider-current');

  assert.deepEqual(
    harness.recorded.map((event) => event.id),
    ['recorded-first'],
  );
  assert.equal(
    harness.emitted.some((event) => event.type === 'session.history'),
    false,
  );
  assert.equal(harness.emitted[0]?.type, 'session.history.error');
  assert.deepEqual(harness.errors, [
    {
      appSessionId: 'stable-app',
      providerSessionId: 'provider-current',
      message: 'index unavailable',
      recoverable: true,
    },
  ]);
});

test('child history loads a canonical replace batch and reports replay failures for retry', async () => {
  let fail = false;
  const events = [transcript('child-first'), transcript('child-second')];
  const harness = createHarness({
    loaders: {
      resolveChain: (appSessionId, providerSessionId) => {
        assert.deepEqual([appSessionId, providerSessionId], ['child-logical', 'child-provider']);
        return ['child-provider'];
      },
      transcriptWindow: async (appSessionId, chain, options) => {
        assert.deepEqual(
          [appSessionId, chain, options],
          [
            'app-1',
            ['child-old', 'child-provider'],
            Object.assign(
              Object.defineProperty({}, 'cursor', { enumerable: true, value: undefined }),
              { role: 'worker' },
            ),
          ],
        );
        if (fail) throw new Error('not flushed');
        return { events, olderCursor: 'v2:0:1:0' };
      },
    },
  });

  await harness.timeline.loadChildHistory(
    childHistoryQuery({ childProviderSessionIds: ['child-old', 'child-provider'] }),
  );

  assert.deepEqual(harness.trace, ['emit:session.history']);
  const page = historyPage(harness.emitted);
  assert.equal(page.appSessionId, 'app-1');
  assert.equal(page.childSessionId, 'child-logical');
  assert.equal(page.mode, 'replace');
  assert.equal(page.olderCursor, 'v2:0:1:0');
  assert.equal(page.loadedCount, 2);
  assert.equal(page.hasMore, true);
  assert.deepEqual(page.progress, []);
  assert.deepEqual(
    page.transcripts.map((event) => [event.appSessionId, event.sourceSessionId, event.role]),
    [
      ['app-1', 'child-logical', 'worker'],
      ['app-1', 'child-logical', 'worker'],
    ],
  );
  fail = true;
  await harness.timeline.loadChildHistory(
    childHistoryQuery({ childProviderSessionIds: ['child-old', 'child-provider'] }),
  );
  assert.deepEqual(harness.errors.at(-1), {
    appSessionId: 'app-1',
    providerSessionId: 'child-provider',
    message: 'not flushed',
    recoverable: true,
  });
  assert.deepEqual(harness.emitted.at(-1), {
    type: 'session.history.error',
    appSessionId: 'app-1',
    childSessionId: 'child-logical',
    message: 'not flushed',
  });
});

test('unchanged child refresh windows do not republish, while explicit loads still answer', async () => {
  const events = [transcript('child-first')];
  const harness = createHarness({
    loaders: {
      resolveChain: () => ['child-provider'],
      transcriptWindow: async () => ({ events }),
    },
  });
  const query = childHistoryQuery();

  await harness.timeline.loadChildHistory(query);
  await harness.timeline.loadChildHistory({ ...query, mode: 'refresh' });
  assert.equal(
    harness.emitted.filter((event) => event.type === 'session.history').length,
    2,
    'the first watched refresh synchronizes its owner even when it matches the explicit load',
  );
  await harness.timeline.loadChildHistory({ ...query, mode: 'refresh' });
  assert.equal(
    harness.emitted.filter((event) => event.type === 'session.history').length,
    2,
    'an unchanged watched window stays silent',
  );

  events.push(transcript('child-second'));
  await harness.timeline.loadChildHistory({ ...query, mode: 'refresh' });
  assert.equal(
    harness.emitted.filter((event) => event.type === 'session.history').length,
    3,
    'a changed watched window republishes',
  );

  await harness.timeline.loadChildHistory(query);
  assert.equal(
    harness.emitted.filter((event) => event.type === 'session.history').length,
    4,
    'an explicit history load always answers',
  );
});

test('a live child with no flushed provider file returns an empty successful history page', async () => {
  const harness = createHarness({
    loaders: {
      resolveChain: () => [],
      transcriptWindow: async (_appSessionId, chain) => {
        assert.deepEqual(chain, ['child-provider']);
        return { events: [] };
      },
    },
  });

  await harness.timeline.loadChildHistory(childHistoryQuery());

  assert.equal(harness.errors.length, 0);
  assert.deepEqual(harness.emitted, [
    {
      type: 'session.history',
      appSessionId: 'app-1',
      childSessionId: 'child-logical',
      progress: [],
      transcripts: [],
      mode: 'replace',
      loadedCount: 0,
      hasMore: false,
    },
  ]);
});

test('child history older page prepends and reports cursor exhaustion', async () => {
  const harness = createHarness({
    loaders: {
      resolveChain: () => ['child-provider'],
      transcriptWindow: async (_appSessionId, _chain, options) =>
        options?.cursor === 'older' ? { events: [transcript('older')] } : { events: [] },
    },
  });

  await harness.timeline.loadChildHistory(
    childHistoryQuery({ role: 'validator', cursor: 'older', limit: 50 }),
  );
  await harness.timeline.loadChildHistory(
    childHistoryQuery({ role: 'validator', cursor: 'done', limit: 50 }),
  );

  const pages = harness.emitted.filter((event) => event.type === 'session.history');
  assert.equal(pages.length, 2);
  const first = historyPage(pages, 0);
  const second = historyPage(pages, 1);
  assert.equal(first.mode, 'prepend');
  assert.equal(first.loadedCount, 1);
  assert.equal(first.hasMore, false);
  assert.equal(first.transcripts[0]?.sourceSessionId, 'child-logical');
  assert.equal(first.transcripts[0]?.role, 'validator');
  assert.equal(second.mode, 'prepend');
  assert.equal(second.loadedCount, 0);
  assert.equal(second.hasMore, false);
});

test('notice appends keep unique IDs, clock, compact type, source, role, and compaction identity', () => {
  const times = [100, 101, 102, 103, 200];
  const harness = createHarness({ now: () => times.shift() ?? 0 });

  harness.timeline.appendStatus('app-1', 'first', 'auto', 'worker-1', 'worker');
  harness.timeline.appendStatus('app-1', 'second', undefined, 'validator-1', 'validator');
  harness.timeline.appendProgress('app-1', 'booting');
  harness.timeline.appendError('app-1', 'it crashed', { errorKind: 'usage_limit', resetsAt: 7 });
  harness.timeline.appendCompaction('app-1', 42, 'worker-1', 'worker', 'summary-1');

  assert.equal(harness.recorded.length, 5);
  const [first, second, progress, failure, compaction] = harness.recorded;
  assert.ok(first && second && progress && failure && compaction);
  assert.equal(new Set(harness.recorded.map((event) => event.id)).size, 5);
  // The id carries the same clock reading as the row it identifies.
  assert.deepEqual(first, {
    id: 'status-2s-0',
    appSessionId: 'app-1',
    sourceSessionId: 'worker-1',
    role: 'worker',
    ts: 100,
    kind: 'status',
    text: 'first',
    compactType: 'auto',
  });
  assert.equal(second.sourceSessionId, 'validator-1');
  assert.equal(second.role, 'validator');
  assert.equal(second.compactType, undefined);
  // A progress row is live-only; an error row carries the provider's details.
  assert.equal(progress.transient, true);
  assert.equal(first.transient, undefined);
  assert.deepEqual(failure, {
    id: 'error-2v-3',
    appSessionId: 'app-1',
    sourceSessionId: 'app-1',
    role: 'primary',
    ts: 103,
    kind: 'error',
    text: 'it crashed',
    isError: true,
    errorKind: 'usage_limit',
    resetsAt: 7,
  });
  assert.deepEqual(compaction, {
    id: 'compaction-worker-1-summary-1',
    appSessionId: 'app-1',
    sourceSessionId: 'worker-1',
    role: 'worker',
    ts: 200,
    kind: 'compaction',
    removedCount: 42,
    compactType: 'auto',
  });
  assert.deepEqual(harness.trace.slice(-2), [
    'record:compaction-worker-1-summary-1',
    'emit:event.appended',
  ]);
});

test('history listing preserves loader ordering and reports loader failures', () => {
  const sessions = [historyEntry('newer', 2), historyEntry('older', 1)];
  let fail = false;
  const harness = createHarness({
    loaders: {
      list: () => {
        if (fail) throw new Error('list failed');
        return sessions;
      },
    },
  });

  harness.timeline.list();
  assert.deepEqual(harness.emitted, [{ type: 'history.list', sessions }]);

  fail = true;
  harness.timeline.list();
  assert.deepEqual(harness.errors, [{ message: 'list failed' }]);
});

test('turn slice failure emits session.history.error with turnRange and outline failure falls back to initial window', async () => {
  const sliceHarness = createHarness({
    loaders: {
      resolveChain: () => ['p-1'],
      turnSlice: async () => {
        throw new Error('disk read timeout');
      },
    },
  });
  await sliceHarness.timeline.load('app-1', undefined, undefined, { start: 2, end: 5 });
  assert.deepEqual(sliceHarness.emitted, [
    {
      type: 'session.history.error',
      appSessionId: 'app-1',
      message: 'disk read timeout',
      turnRange: { start: 2, end: 5 },
    },
  ]);

  const outlineFallbackHarness = createHarness({
    loaders: {
      resolveChain: () => ['p-1'],
      transcriptWindow: async () => ({
        events: [delta('a-1', { text: 'hello' })],
        olderCursor: 'v2:0:5:0',
      }),
      attachTurnOutline: async () => {
        throw new Error('corrupt outline scan');
      },
    },
  });
  await outlineFallbackHarness.timeline.load('app-1');
  const page = historyPage(outlineFallbackHarness.emitted, 0);
  assert.equal(page.mode, 'replace');
  assert.equal(page.olderCursor, 'v2:0:5:0');
  assert.equal(page.turnOutline, undefined);
  assert.deepEqual(
    page.transcripts.map((ev) => ev.id),
    ['a-1'],
  );
});
