import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Environment } from './runtime';
import worker from './worker';

interface EnvOverrides {
  connectionAllowed?: boolean;
  profileReadAllowed?: boolean;
  roomResponse?: Response;
}

function makeEnv(overrides: EnvOverrides = {}) {
  const calls = {
    connectionKeys: [] as string[],
    profileReadKeys: [] as string[],
    roomHandles: [] as string[],
  };
  const env: Environment = {
    WEB_ORIGIN: 'https://remote.example',
    CONNECTION_LIMIT: {
      async limit({ key }) {
        calls.connectionKeys.push(key);
        return { success: overrides.connectionAllowed ?? true };
      },
    },
    PROFILE_READ_LIMIT: {
      async limit({ key }) {
        calls.profileReadKeys.push(key);
        return { success: overrides.profileReadAllowed ?? true };
      },
    },
    ROOMS: {
      idFromName(name: string) {
        calls.roomHandles.push(name);
        return name;
      },
      get() {
        return {
          async fetch() {
            return (
              overrides.roomResponse ??
              new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              })
            );
          },
        };
      },
    },
  };
  return { env, calls };
}

describe('relay worker fetch', () => {
  it('rejects requests from disallowed origins with 403', async () => {
    const { env } = makeEnv();
    const res = await worker.fetch(
      new Request('https://relay.example/v1/handles/alice/challenge', {
        method: 'POST',
        headers: { Origin: 'https://evil.example' },
      }),
      env,
    );
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
  });

  it('answers CORS preflight OPTIONS with 204 and allowed methods', async () => {
    const { env } = makeEnv();
    const res = await worker.fetch(
      new Request('https://relay.example/v1/handles/alice/profile', {
        method: 'OPTIONS',
        headers: { Origin: 'https://remote.example' },
      }),
      env,
    );
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://remote.example');
    assert.equal(res.headers.get('Access-Control-Allow-Methods'), 'GET, POST, DELETE, OPTIONS');
  });

  it('returns 404 for unknown routes and invalid handles', async () => {
    const { env } = makeEnv();
    const badRoute = await worker.fetch(new Request('https://relay.example/unknown'), env);
    assert.equal(badRoute.status, 404);

    const badHandle = await worker.fetch(
      new Request('https://relay.example/v1/handles/BAD_HANDLE!/challenge', { method: 'POST' }),
      env,
    );
    assert.equal(badHandle.status, 404);
  });

  it('enforces PROFILE_READ_LIMIT for GET profile and CONNECTION_LIMIT for other routes', async () => {
    const readLimited = makeEnv({ profileReadAllowed: false });
    const profileRes = await worker.fetch(
      new Request('https://relay.example/v1/handles/alice/profile', {
        method: 'GET',
        headers: { 'CF-Connecting-IP': '203.0.113.10' },
      }),
      readLimited.env,
    );
    assert.equal(profileRes.status, 429);
    assert.equal(profileRes.headers.get('Retry-After'), '60');
    assert.deepEqual(readLimited.calls.profileReadKeys, ['203.0.113.10']);
    assert.deepEqual(readLimited.calls.connectionKeys, []);

    const connLimited = makeEnv({ connectionAllowed: false });
    const challengeRes = await worker.fetch(
      new Request('https://relay.example/v1/handles/alice/challenge', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '203.0.113.11' },
      }),
      connLimited.env,
    );
    assert.equal(challengeRes.status, 429);
    assert.deepEqual(connLimited.calls.connectionKeys, ['203.0.113.11']);
  });

  it('forwards valid handle requests to the room Durable Object and attaches CORS headers', async () => {
    const { env, calls } = makeEnv();
    const res = await worker.fetch(
      new Request('https://relay.example/v1/handles/alice/profile', {
        method: 'GET',
        headers: { Origin: 'https://remote.example' },
      }),
      env,
    );
    assert.equal(res.status, 200);
    assert.deepEqual(calls.roomHandles, ['alice']);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://remote.example');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await res.json(), { ok: true });
  });
});
