import test from 'node:test';
import assert from 'node:assert/strict';
import type { SessionSummary, TranscriptEvent } from '@droidex/protocol';
import { withLocalStorageMap } from '../test/localStorage';
import {
  createSnapshotScheduler,
  loadSessionSnapshot,
  saveSessionSnapshot,
  MAX_SNAPSHOT_TRANSCRIPT_EVENTS,
  MAX_SNAPSHOT_TRANSCRIPT_BYTES,
} from './sessionSnapshot';
import { sessionSummary } from '../test/sessionSummary';
import { textEvent } from '../test/textEvent';

const SNAPSHOT_KEY = 'droid-session-snapshot-v2';

const summary = (id: string, updatedAt = 1) =>
  sessionSummary(id, {
    title: `Chat ${id}`,
    goal: `Chat ${id}`,
    cwd: '/repo',
    createdAt: updatedAt,
    updatedAt,
  });

const event = (id: string, ts: number, text = id) =>
  textEvent(id, { appSessionId: 's1', ts, text });

/** Loads the snapshot from a stored payload, as a relaunch would. */
function loadStored(payload: unknown): ReturnType<typeof loadSessionSnapshot> {
  let snapshot: ReturnType<typeof loadSessionSnapshot>;
  withLocalStorageMap({ [SNAPSHOT_KEY]: JSON.stringify(payload) }, () => {
    snapshot = loadSessionSnapshot();
  });
  return snapshot!;
}

function saveAndLoad(
  sessions: SessionSummary[],
  transcript?: { appSessionId: string; events: TranscriptEvent[] },
): ReturnType<typeof loadSessionSnapshot> {
  let snapshot: ReturnType<typeof loadSessionSnapshot>;
  withLocalStorageMap({}, () => {
    saveSessionSnapshot({
      sessions: Object.fromEntries(sessions.map((item) => [item.appSessionId, item])),
      sessionOrder: sessions.map((item) => item.appSessionId),
      listConfirmedSessionIds: null,
      activeTranscript: transcript,
    });
    snapshot = loadSessionSnapshot();
  });
  return snapshot!;
}

test('missing or corrupt payloads degrade to no snapshot', () => {
  withLocalStorageMap({}, () => {
    assert.equal(loadSessionSnapshot(), undefined);
  });
  for (const raw of ['{not json', '[]', '"text"', '{"sessions":{}}', '{"sessions":["bad"]}']) {
    withLocalStorageMap({ [SNAPSHOT_KEY]: raw }, () => {
      assert.equal(loadSessionSnapshot(), undefined, raw);
    });
  }
});

test('a stored payload keeps only well-formed, unique sessions and their own transcript', () => {
  const cases: Array<[string, unknown, string[], string[] | undefined]> = [
    [
      'entries missing identity fields',
      {
        sessions: [
          summary('good'),
          { ...summary('no-id'), appSessionId: 7 },
          { ...summary('no-title'), title: undefined },
          { ...summary('no-time'), updatedAt: 'yesterday' },
        ],
      },
      ['good'],
      undefined,
    ],
    [
      'duplicate session ids',
      { sessions: [summary('s1', 1), summary('s1', 2)] },
      ['s1'],
      undefined,
    ],
    [
      'malformed and foreign transcript events',
      {
        sessions: [summary('s1')],
        transcript: {
          appSessionId: 's1',
          events: [
            event('ok', 1),
            { ...event('bad-id', 2), id: 9 },
            { ...event('bad-ts', 3), ts: 'now' },
            { ...event('foreign', 4), appSessionId: 's2' },
          ],
        },
      },
      ['s1'],
      ['ok'],
    ],
    [
      'a transcript for an unknown session',
      {
        sessions: [summary('s1')],
        transcript: {
          appSessionId: 'ghost',
          events: [{ ...event('a', 1), appSessionId: 'ghost' }],
        },
      },
      ['s1'],
      undefined,
    ],
  ];
  for (const [label, payload, sessionOrder, transcriptIds] of cases) {
    const snapshot = loadStored(payload);
    assert.deepEqual(snapshot?.sessionOrder, sessionOrder, label);
    assert.deepEqual(
      snapshot?.transcript?.events.map((item) => item.id),
      transcriptIds,
      label,
    );
  }
});

test('the transcript is capped to the newest events and the byte budget', () => {
  const many = Array.from({ length: 20_000 }, (_, i) => event(`e${i}`, i));
  let inspected = 0;
  const tail = new Proxy(many, {
    get(target, property, receiver) {
      if (typeof property === 'string' && /^\d+$/.test(property)) inspected += 1;
      return Reflect.get(target, property, receiver);
    },
  });
  const counted = saveAndLoad([summary('s1')], { appSessionId: 's1', events: tail });
  assert.equal(counted?.transcript?.events.length, MAX_SNAPSHOT_TRANSCRIPT_EVENTS);
  assert.equal(counted?.transcript?.events[0]?.id, 'e19960');
  assert.equal(inspected, MAX_SNAPSHOT_TRANSCRIPT_EVENTS);

  const bulky = Array.from({ length: MAX_SNAPSHOT_TRANSCRIPT_EVENTS }, (_, i) =>
    event(`big-${i}`, i, 'x'.repeat(64 * 1024)),
  );
  const bounded = saveAndLoad([summary('s1')], { appSessionId: 's1', events: bulky });
  const kept = bounded?.transcript?.events ?? [];
  assert.ok(kept.length < bulky.length, 'oldest events dropped to fit the byte budget');
  assert.ok(
    JSON.stringify(kept).length <= MAX_SNAPSHOT_TRANSCRIPT_BYTES,
    'serialized size within budget',
  );
});

test('an unchanged push never cancels a pending write', (t) => {
  // Regression: the previous effect-owned timer was cleared by React cleanup
  // when an unrelated state change re-ran the effect, silently dropping the
  // scheduled snapshot.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  withLocalStorageMap({}, () => {
    const scheduler = createSnapshotScheduler(400);
    const sessions = { s1: summary('s1') };
    const sessionOrder = ['s1'];
    scheduler.push({ sessions, sessionOrder, listConfirmedSessionIds: null });
    t.mock.timers.tick(200);
    scheduler.push({ sessions, sessionOrder, listConfirmedSessionIds: null });
    t.mock.timers.tick(200);
    assert.deepEqual(loadSessionSnapshot()?.sessionOrder, ['s1']);
  });
});
