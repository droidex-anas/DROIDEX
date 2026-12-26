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
