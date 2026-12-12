import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createIdentity,
  encodeProfilePayload,
  isRecord,
  MAX_PROFILE_PAYLOAD_LENGTH,
  type PublicProfileSnapshot,
} from '../../../packages/remote/src/index.js';
import { publishProfile, readPublishedProfile } from './profilePublication.js';

const snapshot: PublicProfileSnapshot = {
  version: 3,
  displayName: 'Anas',
  username: 'anas',
  generatedAt: 1_800_000_000_000,
  generatedDay: '2027-01-15',
  lifetimeTokens: 100,
  tokensReported: true,
  tokensComplete: true,
  peakDayTokens: 100,
  sessions: 1,
  currentStreak: 1,
  longestStreak: 1,
  trackingDay: '2023-11-14',
  days: [],
  harnesses: [],
  models: [],
};

test('rejects a public profile whose declared response size exceeds the limit', async (t) => {
  const identity = await createIdentity();
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json(
      {},
      {
        headers: {
          'content-length': String(MAX_PROFILE_PAYLOAD_LENGTH + 4097),
        },
      },
    ),
  );

  await assert.rejects(
    readPublishedProfile('wss://relay.test', 'anas', identity),
    /relay response was too large/,
  );
});

test('publishing sends the publication the caller saw, and a relay conflict means it changed', async (t) => {
  const identity = await createIdentity();
  const payload = encodeProfilePayload(snapshot);
  const sent: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith('/profile-challenge'))
      return Response.json({ challenge: 'c'.repeat(43) });
    assert.equal(init?.method, 'POST');
    sent.push(JSON.parse(String(init.body)));
    return new Response(null, { status: 409 });
  });

  // The owner revoked after the caller read `seen`; the relay holds nothing now.
  const seen = encodeProfilePayload({ ...snapshot, lifetimeTokens: 50 });
  await assert.rejects(
    publishProfile('wss://relay.test', 'anas', identity, seen, payload),
    /public profile changed/i,
  );
  assert.ok(isRecord(sent[0]));
  assert.equal(sent[0].currentPayload, seen);
  assert.equal(sent.length, 1);
});
