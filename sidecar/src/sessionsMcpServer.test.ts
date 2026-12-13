import assert from 'node:assert/strict';
import { request } from 'node:http';
import test, { type TestContext } from 'node:test';
import type { ServerEvent, SidebarRequest } from '@droidex/protocol';
import { SessionManager } from './SessionManager.js';
import { SessionModelSettings } from './SessionModelSettings.js';
import { CodexProvider } from './providers/codex/CodexProvider.js';
import { codexSession, fakeClient } from './providers/codex/codexTestSupport.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  chatCommand,
  createSessionManagerTestContext,
  deferred,
} from './testing/sessionManagerTestContext.js';

test('only the configured local bearer client can call the session and secret tools', async (t) => {
  const { config } = await startServer(t);
  const post = (headers: Record<string, string>) =>
    new Promise((resolve, reject) => {
      const req = request(config.url, { method: 'POST', headers }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
  assert.equal(await post({}), 401);
  assert.equal(await post({ Authorization: 'Bearer wrong' }), 401);
  assert.equal(await post({ Origin: 'https://example.org' }), 403);
  assert.equal(await post({ Host: 'example.org' }), 403);
  assert.equal(config.oauth, false);
});

async function startServer(t: TestContext, onEvent?: (event: ServerEvent) => void) {
  const h = createSessionManagerTestContext({
    realSessionTools: true,
    onEvent,
    beforeFirstTurn: async (session) => {
      if (session.startedBy && session.provider === 'droid') session.provider = 'claude';
    },
  });
  t.after(() => h.dispose());
  await h.create(chatCommand('owner'));
  const config = h.runtime.createCalls[0]?.mcpServers?.find(
    (server) => server.name === 'droidex-sessions',
  );
  assert.ok(config && 'url' in config && config.type === 'http');
  return { config, h };
}

async function connect(t: TestContext, onEvent?: Parameters<typeof startServer>[1]) {
  const { config, h } = await startServer(t, onEvent);
  const client = new Client({ name: 'session-test', version: '1' });
  const headers = Object.fromEntries(
    (config.headers ?? []).map(({ name, value }) => [name, value]),
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers } }),
  );
  t.after(() => client.close());
  return { h, client };
}

test('stopping the starter during first-turn settings cancels the prompt and tells the caller', async (t) => {
  const { h, client } = await connect(t);
  t.mock.method(h.runtime, 'status', () => ({
    mode: 'cli_auth',
    droidPath: '/test/droid',
    apiKeyConfigured: true,
  }));
  const waiting = deferred();
  const settings = deferred();
  t.mock.method(SessionModelSettings.prototype, 'waitForMutations', () => {
    waiting.resolve();
    return settings.promise;
  });
  const start = client.callTool({
    name: 'session_start',
    arguments: { title: 'Test', prompt: 'Go' },
  });
  await Promise.race([
    waiting.promise,
    start.then((reply) => assert.fail(JSON.stringify(reply.content))),
  ]);
  await h.handle({ type: 'session.interrupt', appSessionId: 'provider-1' });
  settings.resolve();
  const result = await start;
  assert.deepEqual(h.provider.session('provider-2').prompts, []);
  assert.equal(result.isError, true);
  assert.deepEqual(result.content, [
    {
      type: 'text',
      text: 'The starting chat was stopped. The new chat did not receive its prompt.',
    },
  ]);
});

test(
  'a Codex report contains only the turn that settled when speech overlaps a typed tail',
  { timeout: 15_000 },
  async (t) => {
    const rows = deferred<SidebarRequest>();
    const beginning = deferred();
    const tail = deferred();
    const started = deferred();
    const { client: codex, notifications } = fakeClient((method) => {
      if (method === 'thread/start') return { thread: { id: 'thread-1' } };
      if (method === 'turn/start') {
        started.resolve();
        return { turn: { id: 'typed' } };
      }
    });
    t.mock.method(
      CodexProvider.prototype,
      'create',
      async ({ appSessionId }: { appSessionId?: string }) => {
        assert.ok(appSessionId);
        const session = codexSession(codex, appSessionId);
        await session.open();
        return session;
      },
    );
    t.mock.method(SessionManager.prototype, 'providerCatalog', async () => [
      { provider: 'codex', readiness: 'ready', models: [] },
    ]);
    const { h, client } = await connect(t, (event) => {
      if (event.type === 'sidebar.request') rows.resolve(event.request);
      if (event.type === 'event.appended' && event.event.text === 'typed beginning ')
        beginning.resolve();
      if (event.type === 'event.appended' && event.event.text === 'typed ending') tail.resolve();
    });
    const owner = h.provider.session('provider-1');
    await owner.waitForPrompts(1);
    await h.waitForIdle();
    const reply = await client.callTool({
      name: 'session_start',
      arguments: { title: 'Review', prompt: 'Go', harness: 'codex', report_back: true },
    });
    assert.notEqual(reply.isError, true, JSON.stringify(reply.content));
    await started.promise;
    const notify = (method: string, params: object) =>
      notifications.get(method)?.({ threadId: 'thread-1', ...params });
    const delta = (turnId: string, text: string) =>
      notify('item/agentMessage/delta', { turnId, itemId: turnId, delta: text });
    notify('turn/started', { turn: { id: 'typed' } });
    delta('typed', 'typed beginning ');
    await beginning.promise;
    delta('typed', 'typed ending');
    notify('turn/completed', { turn: { id: 'typed', status: 'completed' } });
    notify('turn/started', { turn: { id: 'spoken' } });
    delta('spoken', 'spoken reply');
    await tail.promise;
    notify('turn/completed', { turn: { id: 'spoken', status: 'completed' } });
    const request = await rows.promise;
    await h.handle({
      type: 'sidebar.result',
      result: {
        requestId: request.requestId,
        kind: 'rows',
        rows: (request.query.appSessionIds ?? []).map((appSessionId) => ({
          appSessionId,
          title: appSessionId,
          status: 'ready',
          label: 'Recent',
          unread: false,
        })),
      },
    });
    await owner.waitForPrompts(2);
    assert.match(
      owner.prompts[1],
      /finished, 1 line:\n(?:spoken reply|typed beginning typed ending)$/,
    );
  },
);

// The SDK server would strip unknown fields before the tool's own strict parse.
test('session_start over HTTP refuses unknown and oversized inputs as one text block', async (t) => {
  const { h, client } = await connect(t);
  const start = (await client.listTools()).tools.find((tool) => tool.name === 'session_start');
  assert.ok(start);
  assert.match(JSON.stringify(start.inputSchema.properties?.prompt), /"maxLength":8192/);
  for (const [input, text] of [
    [{ prompt: 'Hello', autonomy: 'off' }, 'autonomy: omit this field.'],
    [{ prompt: 'a'.repeat(8193) }, 'prompt: 8,193 characters; the limit is 8,192.'],
  ] as const) {
    const reply = await client.callTool({
      name: 'session_start',
      arguments: { title: 'Test', ...input },
    });
    assert.equal(reply.isError, true);
    assert.deepEqual(reply.content, [{ type: 'text', text }]);
  }
  assert.equal(h.runtime.createCalls.length, 1);
});
