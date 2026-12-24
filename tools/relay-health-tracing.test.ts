import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Environment } from '../relay/src/runtime';
import worker from '../relay/src/worker';

function makeEnv(): Environment {
  return {
    WEB_ORIGIN: 'https://remote.example',
    CONNECTION_LIMIT: { async limit() { return { success: true }; } },
    PROFILE_READ_LIMIT: { async limit() { return { success: true }; } },
    ROOMS: {
      idFromName(name: string) {
        return name;
      },
      get() {
        return {
          async fetch(request: Request) {
            return new Response(
              JSON.stringify({ seenRequestId: request.headers.get('X-Request-ID') }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          },
        };
      },
    },
  };
}

describe('relay /health and X-Request-ID tracing', () => {
  it('returns 200 JSON from GET /health with Cache-Control: no-store and X-Request-ID', async () => {
    const res = await worker.fetch(new Request('https://relay.example/health'), makeEnv());
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.ok(res.headers.get('X-Request-ID'));
    assert.deepEqual(await res.json(), { ok: true, service: 'droidex-relay' });
  });

  it('preserves a valid incoming X-Request-ID on responses and forwarded room requests', async () => {
    const res = await worker.fetch(
      new Request('https://relay.example/v1/handles/alice/profile', {
        method: 'GET',
        headers: { 'X-Request-ID': 'req-trace-123' },
      }),
      makeEnv(),
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('X-Request-ID'), 'req-trace-123');
    assert.deepEqual(await res.json(), { seenRequestId: 'req-trace-123' });
  });

  it('replaces invalid incoming X-Request-ID values with a generated UUID', async () => {
    const res = await worker.fetch(
      new Request('https://relay.example/health', {
        headers: { 'X-Request-ID': 'bad id with spaces!' },
      }),
      makeEnv(),
    );
    assert.equal(res.status, 200);
    const id = res.headers.get('X-Request-ID') ?? '';
    assert.notEqual(id, 'bad id with spaces!');
    assert.match(id, /^[0-9a-f-]{36}$/i);
  });
});
