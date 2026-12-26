import assert from 'node:assert/strict';
import test from 'node:test';
import {
  encodeProfilePayload,
  profileShareProof,
  publicKey,
  signIdentity,
  type PublicProfileSnapshot,
} from '../../../packages/remote/src/index.js';
import { createRemoteHost } from './host.js';
import { loadHostState } from './hostState.js';

test('a published profile blocks relay and username changes through the host boundary', async (t) => {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const privateKey = await crypto.subtle.exportKey('jwk', keys.privateKey);
  const ownerKey = publicKey(await crypto.subtle.exportKey('jwk', keys.publicKey));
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
  const payload = encodeProfilePayload(snapshot);
  const signature = await signIdentity(keys.privateKey, profileShareProof('anas', payload));
  let relayUnavailable = false;
  const requested: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    requested.push(String(input));
    if (relayUnavailable) return new Response(null, { status: 503 });
    return Response.json({ payload, publicKey: ownerKey, signature });
  });
  const stored = JSON.stringify({
    usernameClaimed: true,
    settings: {
      profile: { displayName: 'Anas', username: 'anas' },
      enabled: false,
      relayUrl: 'wss://old-relay.test',
      clientUrl: 'https://droidex.test',
      trustDays: 7,
      keepAwake: false,
      workspace: '',
    },
    privateKey,
    subscriptions: {},
    authenticatorReady: false,
    lastStep: -1,
    failures: 0,
    lockedUntil: 0,
    devices: [],
  });
  const host = await createRemoteHost({
    load: async () => stored,
    save: async () => undefined,
    bridgeInfo: async () => ({ port: 1, token: 'unused' }),
    desktop: {
      open: () => undefined,
      close: () => undefined,
      call: () => undefined,
      listen: () => () => undefined,
      openTerminal: () => ({ post: () => undefined, close: () => undefined }),
    },
    changed: () => undefined,
    keepAwake: () => undefined,
    defaults: { relayUrl: '', clientUrl: '' },
  });
  try {
    await assert.rejects(
      host.configure({ relayUrl: 'wss://new-relay.test' }),
      /Unpublish your profile before changing username or relay/,
    );
    await assert.rejects(
      host.configure({ profile: { displayName: 'Anas', username: 'anas-new' } }),
      /Unpublish your profile before changing username or relay/,
    );
    assert.deepEqual(requested, [
      'https://old-relay.test/v1/handles/anas/profile',
      'https://old-relay.test/v1/handles/anas/profile',
    ]);

    relayUnavailable = true;
    await assert.rejects(
      host.configure({ relayUrl: 'wss://new-relay.test' }),
      /Could not load the public profile/,
    );
    assert.equal(host.snapshot().relayUrl, 'wss://old-relay.test');
  } finally {
    await host.close();
  }
});

function hostOptions(
  defaults = { relayUrl: 'wss://relay.test', clientUrl: 'https://client.test' },
) {
  const options = {
    stored: null as string | null,
    load: async () => options.stored,
    save: async (value: string) => {
      options.stored = value;
    },
    bridgeInfo: async () => ({ port: 1, token: 'unused' }),
    desktop: {
      open() {},
      close() {},
      call() {},
      listen: () => () => {},
      openTerminal: () => ({ post() {}, close() {} }),
    },
    changed() {},
    keepAwake() {},
    defaults,
  };
  return options;
}

type RelayAnswer = 'claimed' | 'owned-by-another-key' | 'down' | 'offline';

// A relay that answers a claim the way `answer.current` says, and records the claims it saw.
function mockRelay(t: test.TestContext, answer: { current: RelayAnswer }): string[] {
  const claims: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (answer.current === 'offline') throw new TypeError('fetch failed');
    if (answer.current === 'down') return new Response(null, { status: 503 });
    if (url.pathname.endsWith('/challenge')) return Response.json({ challenge: 'test-challenge' });
    if (url.pathname.endsWith('/claim')) {
      claims.push(`${url.host}${url.pathname}`);
      return new Response(null, { status: answer.current === 'claimed' ? 200 : 403 });
    }
    if (url.pathname.endsWith('/profile')) return new Response(null, { status: 404 });
    throw new Error('Unexpected relay request');
  });
  return claims;
}

test('a username another key owns is refused and nothing about the profile is saved', async (t) => {
  const answer: { current: RelayAnswer } = { current: 'owned-by-another-key' };
  mockRelay(t, answer);
  const options = hostOptions();
  const host = await createRemoteHost(options);
  t.after(() => host.close());

  await assert.rejects(
    host.configure({ profile: { displayName: 'New owner', username: 'taken-name' } }),
    { message: '@taken-name is taken. Try another.' },
  );
  assert.deepEqual(host.snapshot().profile, { displayName: '', username: '' });
  assert.equal(host.snapshot().usernameClaimed, false);
  assert.equal(options.stored, null);
  await assert.rejects(host.setup(), { message: 'Claim your username first' });

  answer.current = 'claimed';
  const claimed = await host.configure({
    profile: { displayName: 'New owner', username: 'free-name' },
  });
  assert.deepEqual(claimed.profile, { displayName: 'New owner', username: 'free-name' });
  assert.equal(claimed.usernameClaimed, true);
  const saved = await loadHostState(options.load, options.defaults);
  assert.equal(saved.usernameClaimed, true);
  assert.equal(saved.settings.profile.username, 'free-name');
  assert.match((await host.setup()).uri, /^otpauth:/);
});

test('a relay that is down or out of reach is reported as unreachable, not as a taken name', async (t) => {
  const answer: { current: RelayAnswer } = { current: 'down' };
  mockRelay(t, answer);
  const host = await createRemoteHost(hostOptions());
  t.after(() => host.close());
  const unreachable = { message: 'Can’t reach the relay. Check your connection and try again.' };

  const profile = { displayName: 'New owner', username: 'free-name' };
  await assert.rejects(host.configure({ profile }), unreachable);
  answer.current = 'offline';
  await assert.rejects(host.configure({ profile }), unreachable);
  assert.equal(host.snapshot().profile.username, '');
  assert.equal(host.snapshot().usernameClaimed, false);
});

test('changing the relay claims the username there before the change is kept', async (t) => {
  const answer: { current: RelayAnswer } = { current: 'claimed' };
  const claims = mockRelay(t, answer);
  const host = await createRemoteHost(hostOptions());
  t.after(() => host.close());
  await host.configure({ profile: { displayName: 'Owner', username: 'owner' } });

  answer.current = 'owned-by-another-key';
  await assert.rejects(host.configure({ relayUrl: 'wss://taken-relay.test' }), {
    message: '@owner is taken. Try another.',
  });
  assert.equal(host.snapshot().relayUrl, 'wss://relay.test');
  assert.equal(host.snapshot().usernameClaimed, true);

  answer.current = 'claimed';
  const moved = await host.configure({ relayUrl: 'wss://new-relay.test' });
  assert.equal(moved.relayUrl, 'wss://new-relay.test');
  assert.equal(moved.usernameClaimed, true);
  assert.deepEqual(claims, [
    'relay.test/v1/handles/owner/claim',
    'taken-relay.test/v1/handles/owner/claim',
    'new-relay.test/v1/handles/owner/claim',
  ]);
});

test('a username saved before claiming moved to step 1 is claimed on its next save', async (t) => {
  const answer: { current: RelayAnswer } = { current: 'claimed' };
  const claims = mockRelay(t, answer);
  const options = hostOptions();
  // What the earlier flow stored: a username the relay never registered, with no ownership flag.
  options.stored = JSON.stringify({
    settings: {
      profile: { displayName: 'Owner', username: 'owner' },
      enabled: false,
      relayUrl: 'wss://relay.test',
      clientUrl: 'https://client.test',
      trustDays: 7,
      keepAwake: false,
      workspace: '',
    },
    subscriptions: {},
    authenticatorReady: false,
    lastStep: -1,
    failures: 0,
    lockedUntil: 0,
    devices: [],
  });
  const host = await createRemoteHost(options);
  t.after(() => host.close());
  assert.equal(host.snapshot().usernameClaimed, false);
  await assert.rejects(host.setup(), { message: 'Claim your username first' });

  // A setting that is not the profile leaves the claim for the profile's own save.
  await host.configure({ keepAwake: true });
  assert.deepEqual(claims, []);

  const claimed = await host.configure({ profile: { displayName: 'Owner', username: 'owner' } });
  assert.equal(claimed.usernameClaimed, true);
  assert.deepEqual(claims, ['relay.test/v1/handles/owner/claim']);
});
