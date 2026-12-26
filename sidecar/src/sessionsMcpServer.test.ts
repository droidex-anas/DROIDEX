import assert from 'node:assert/strict';
import { readFile, realpath } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { ProjectService } from './projects/ProjectService.js';
import {
  assistantTextDelta,
  FakeFactorySession,
  fakeProviderSession,
} from './testing/fakeFactoryRuntime.js';
import test, { type TestContext } from 'node:test';
import type { ServerEvent } from '@droidex/protocol';
import { SessionManager } from './SessionManager.js';
import { droidexHistoryDir } from './droidexPaths.js';
import { SessionModelSettings } from './SessionModelSettings.js';
import { CodexProvider } from './providers/codex/CodexProvider.js';
import { codexSession, fakeClient } from './providers/codex/codexTestSupport.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { fastForward } from './testing/fastForward.js';
import {
  chatCommand,
  createSessionManagerTestContext,
} from './testing/sessionManagerTestContext.js';
import { deferred } from './testing/deferred.js';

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
  let projects: Promise<ProjectService> | undefined;
  const h = createSessionManagerTestContext({
    loadProjects: () => (projects ??= ProjectService.open(join(h.home, 'projects'), () => {})),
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

test(
  'a folderless chat discovers a workspace and starts work there through the same session tools as other chats',
  { timeout: 15000 },
  async (t) => {
    const { h, client } = await connect(t);
    const queue: FakeFactorySession[] = [];
    t.mock.method(h.manager, 'providerCatalog', async () => [
      { provider: 'codex', readiness: 'ready', models: [] },
    ]);
    t.mock.method(
      CodexProvider.prototype,
      'create',
      async ({ appSessionId }: { appSessionId: string }) => {
        const next = queue.shift();
        assert.ok(next);
        return fakeProviderSession(appSessionId, next);
      },
    );
    const owner = h.provider.session('provider-1');
    await owner.waitForPrompts(1);
    await h.waitForIdle();
    assert.equal(h.manager.sessionSummary('provider-1')?.workspaceKind, 'none');
    const tools = await h.manager.outsideSessionTools({
      clientId: 'outside',
      name: 'Agent',
      cap: () => 'medium',
    });
    // The outside agent starts the first chat in a folder, which the folderless chat then finds.
    for (const outside of [true, false]) {
      const call = async (name: string, args: Record<string, unknown>) => {
        const tool = tools.find((entry) => entry.name === name);
        assert.ok(tool);
        const reply = outside
          ? await tool.handler(args)
          : await client.callTool({ name, arguments: args });
        assert.ok(typeof reply !== 'string');
        assert.notEqual(reply.isError, true, JSON.stringify(reply.content));
        assert.ok(Array.isArray(reply.content));
        const block = reply.content[0];
        assert.ok(block.type === 'text');
        return JSON.parse(block.text) as {
          sessionId: string;
          lastReply?: string;
          workspaceFolders?: string[];
          ok: boolean;
        };
      };
      const listing = await call('session_list', {});
      assert.deepEqual(listing.workspaceFolders, outside ? undefined : [await realpath(h.home)]);
      const chat = new FakeFactorySession(outside ? 'external' : 'internal', {}, h.calls);
      queue.push(chat);
      const answer = outside ? 'Outside answer' : 'Ordinary answer';
      chat.queueStreamEvents([assistantTextDelta(answer)]);
      const first = chat.deferNextStream();
      const { sessionId } = await call('session_start', {
        title: 'Review',
        prompt: 'Check',
        folder: outside ? h.home : listing.workspaceFolders?.[0],
        harness: 'codex',
        report_back: !outside,
      });
      assert.equal(h.manager.sessionSummary(sessionId)?.cwd, await realpath(h.home));
      await chat.waitForPrompts(1);
      const reading = outside ? call('session_read', { sessionId, wait_seconds: 5 }) : undefined;
      if (outside) await h.waitForIdle();
      if (!outside) t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
      first.resolve();
      if (!outside) {
        await fastForward(t, owner.waitForPrompts(2));
        t.mock.timers.reset();
        assert.match(owner.prompts[1], /Ordinary answer/);
      }
      assert.equal((await (reading ?? call('session_read', { sessionId }))).lastReply, answer);
      const second = chat.deferNextStream();
      const sent = call('session_send', { sessionId, text: 'Follow up' });
      await Promise.race([chat.waitForPrompts(2), sent]);
      assert.match(chat.prompts[1], /Follow up/);
      const stopped = call('session_stop', { sessionId });
      try {
        assert.equal((await stopped).sessionId, sessionId);
      } finally {
        second.resolve();
      }
      assert.ok((await sent).ok);
      assert.ok(h.calls.some((c) => c.method === 'interrupt' && c.args[0] === chat.sessionId));
      await h.waitForIdle();
    }
    assert.deepEqual(h.manager['projects']?.list(), []);
  },
);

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
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    notify('turn/completed', { turn: { id: 'spoken', status: 'completed' } });
    await fastForward(t, owner.waitForPrompts(2));
    assert.match(
      owner.prompts[1],
      /finished, 1 line:\n(?:spoken reply|typed beginning typed ending)$/,
    );
  },
);

test('session tools list, pin and archive chats with no window attached', async (t) => {
  const { h, client } = await connect(t);
  await h.create(chatCommand('pinned', { cwd: h.home }));
  await h.create(chatCommand('archived', { cwd: h.home }));
  await h.waitForIdle();
  const call = async (name: string, args: Record<string, unknown>) => {
    const reply = await client.callTool({ name, arguments: args });
    assert.notEqual(reply.isError, true, JSON.stringify(reply.content));
    assert.ok(Array.isArray(reply.content) && reply.content[0].type === 'text');
    return JSON.parse(reply.content[0].text) as {
      sessions: { sessionId: string; title: string; pinned?: true }[];
    };
  };
  const listed = async () =>
    (await call('session_list', {})).sessions.map((chat) => [chat.title, chat.pinned ?? false]);
  assert.deepEqual((await listed()).sort(), [
    ['archived', false],
    ['pinned', false],
  ]);
  await call('session_mark', { sessionId: 'provider-2', mark: 'pinned' });
  await call('session_mark', { sessionId: 'provider-3', mark: 'archived' });
  assert.deepEqual(await listed(), [['pinned', true]]);

  // The sidecar owns the change: saved on disk and broadcast to any window that connects later.
  await h.manager.chatOrganization.flush();
  const saved = JSON.parse(
    await readFile(join(droidexHistoryDir(), 'chat-organization.json'), 'utf8'),
  ) as { chats: Record<string, object> };
  assert.deepEqual(Object.keys(saved.chats).sort(), ['provider-2', 'provider-3']);
  assert.ok(
    h.events.some(
      (event) =>
        event.type === 'chats.organization' && event.chats['provider-3']?.archivedAt !== undefined,
    ),
  );
});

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
