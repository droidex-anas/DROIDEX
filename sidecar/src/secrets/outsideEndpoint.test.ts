import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { ServerEvent } from '@droidex/protocol';
import { startOutsideEndpoint } from './outsideEndpoint.js';
import type { DesktopSecretsChannel, OutsideChange, SecretsOp } from './secretsChannel.js';

const TOKEN = 'good-token-0123456789abcdef';
const listTools = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const folder = realpathSync(mkdtempSync(path.join(tmpdir(), 'outside-secrets-')));

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  assert.ok(address && typeof address === 'object');
  return address.port;
}

// Main as the endpoint sees it: one connected client, decisions that wait
// until the card is aborted, and a push for what main would announce.
async function setup(t: test.TestContext) {
  const port = await freePort();
  const ops: SecretsOp[] = [];
  const emitted: ServerEvent[] = [];
  const listeners: ((change: OutsideChange) => void)[] = [];
  const push = (change: OutsideChange) => {
    for (const listener of listeners) listener(change);
  };
  let reportListening = (): void => undefined;
  const listening = new Promise<void>((resolve) => (reportListening = resolve));
  let reportWaiting = (): void => undefined;
  const waiting = new Promise<void>((resolve) => (reportWaiting = resolve));
  const channel: DesktopSecretsChannel = {
    request: (op) => {
      const sent: SecretsOp = op;
      ops.push(sent);
      let result: unknown = {};
      if (sent.kind === 'outside-watch')
        queueMicrotask(() => {
          push({ type: 'listen', port });
        });
      if (sent.kind === 'identify-client')
        result = { client: sent.token === TOKEN ? { id: 'c1', name: 'CLI' } : null };
      if (sent.kind === 'outside-status') reportListening();
      return Promise.resolve(result as never);
    },
    waitForDecision: (_id, _ms, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason as Error));
        reportWaiting();
      }),
    onOutsideChange: (listener) => listeners.push(listener),
  };
  const endpoint = startOutsideEndpoint(channel, (event) => emitted.push(event));
  t.after(() => endpoint.close());
  await listening;

  const call = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${String(port)}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${TOKEN}`,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  // fetch cannot send its own Host header, which is the point of this one.
  const statusWithHost = (host: string) =>
    new Promise<number | undefined>((resolve, reject) => {
      const sent = request(
        { port, path: '/mcp', method: 'POST', headers: { host, authorization: `Bearer ${TOKEN}` } },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      );
      sent.on('error', reject);
      sent.end(JSON.stringify(listTools));
    });
  return { call, statusWithHost, push, ops, emitted, waiting };
}

test('only a connected client, from outside a browser, reaches the tools', async (t) => {
  const { call, statusWithHost } = await setup(t);

  assert.equal(
    (await call(listTools, { authorization: 'Bearer wrong-token-0123456789' })).status,
    401,
  );
  assert.equal((await call(listTools, { authorization: '' })).status, 401);
  assert.equal((await call(listTools, { origin: 'https://example.com' })).status, 403);
  assert.equal(await statusWithHost('attacker.example'), 403);

  const listed = (await (await call(listTools)).json()) as {
    result: { tools: { name: string }[] };
  };
  assert.deepEqual(listed.result.tools.map((entry) => entry.name).sort(), [
    'secret_list',
    'secret_request',
    'secret_run',
  ]);
});

test('disconnecting a client ends its waiting run before anything ran', async (t) => {
  const { call, push, ops, emitted, waiting } = await setup(t);

  const pending = call({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'secret_run',
      arguments: { argv: ['env'], secrets: ['GH_TOKEN'], cwd: folder },
    },
  });
  await waiting;
  const opened = emitted.find((event) => event.type === 'secret.outside_opened');
  assert.ok(opened);
  assert.equal(opened.card.agent.name, 'CLI');
  assert.ok(ops.some((op) => op.kind === 'open-run' && 'clientId' in op && op.clientId === 'c1'));

  push({ type: 'revoked', clientId: 'c1' });

  assert.match(await (await pending).text(), /disconnected/);
  assert.ok(emitted.some((event) => event.type === 'secret.outside_closed'));
  assert.ok(ops.some((op) => op.kind === 'cancel'));
  assert.ok(!ops.some((op) => op.kind === 'take-values'));
});
