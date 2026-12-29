import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { McpServerConfig } from '@factory/droid-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ProviderKind } from '@droidex/protocol';

import { mcpSwitches } from '../mcpSwitches.js';
import { blockedDuringAutoFix } from '../projects/gateApproval.js';
import { loadFactoryMcpServers } from '../FactoryMcpConfig.js';
import { TaggableServers, type TagChat } from '../taggableServers.js';
import { startFakeConnectorService } from '../testing/fakeConnectorService.js';
import { createInteractionsHarness } from '../testing/sessionInteractionsSupport.js';
import { toolGuide } from '../toolGuide.js';
import { connectorInteractions } from './chatConnectors.js';
import { withConnectors } from './connectorGateway.js';
import { CONNECTOR_CONFIRMATION } from './connectorPolicy.js';
import { Connectors } from './Connectors.js';
import { secureFetch } from './connectorSignIn.js';
import type { StoredConnector } from './connectorsFile.js';
import { SharedServers } from './sharedServers.js';

const SERVER = 'droidex-my-pages';
type FakeService = Awaited<ReturnType<typeof startFakeConnectorService>>;

/** What the composer lists of the connectors, for a new chat or one with these servers. */
async function tags(service: Connectors, chat: TagChat, names?: string[]): Promise<string[]> {
  const open = names && { names, failed: [], isReopening: false, isResumed: false };
  const chats = { serversOf: () => open, restart: () => assert.fail() };
  const taggable = new TaggableServers(chats, service, new SharedServers(service));
  const { servers } = await taggable.list(
    { ...chat, ...(names ? { appSessionId: 'chat' } : {}) },
    0,
  );
  return servers.flatMap(({ owner, name, status }) =>
    owner === 'connector' ? `${name} ${status}` : [],
  );
}

/** A signed-in connector to a fake service, and a chat at full autonomy to give it to. */
async function connected(t: TestContext, prepare?: (service: FakeService) => void) {
  const service = await startFakeConnectorService();
  prepare?.(service);
  t.after(() => service.close());
  let stored: readonly StoredConnector[] = [];
  const connectors = new Connectors({
    read: () => Promise.resolve([...stored]),
    write: (next) => {
      stored = next;
      return Promise.resolve();
    },
  });
  // The browser: it follows the sign-in to the loopback address DROIDEX listens on.
  const browser = (url: string) => void fetch(url).then((response) => response.text());
  await connectors.add({ name: 'Pages', url: service.url }, browser);
  t.after(() => connectors.remove(SERVER));

  let cardOpened: (requestId: string) => void = () => undefined;
  const { interactions, emitted, addLiveSession } = createInteractionsHarness({
    requestOpened: (_, requestId) => {
      cardOpened(requestId);
    },
  });
  addLiveSession('chat').summary.autonomy = 'high';
  const open = async (kind: ProviderKind = 'claude') => {
    const mcp = await withConnectors(
      { servers: [], configs: [], ...(kind === 'codex' ? { inAppServers: [] } : {}) },
      kind,
      { id: 'chat' },
      (ref) => interactions.interactionsFor(ref),
      connectors,
    );
    t.after(() => Promise.all(mcp.servers.map((server) => server.close())));
    return mcp;
  };
  /** Answers the next card, once it is on screen. */
  const answer = async (outcome: string) => {
    const requestId = await new Promise<string>((resolve) => {
      cardOpened = resolve;
    });
    const card = emitted.findLast((event) => event.type === 'approval.requested');
    assert.ok(card);
    assert.ok(await interactions.respondToApproval('chat', requestId, outcome));
    return card.request;
  };
  /** The next card, once it is on screen and before anyone answers it. */
  const nextCard = () =>
    new Promise<void>((resolve) => {
      cardOpened = () => {
        resolve();
      };
    });
  return {
    service,
    connectors,
    interactions,
    emitted,
    open,
    answer,
    nextCard,
    browser,
    stored: () => stored,
  };
}

async function harness(t: TestContext, config: McpServerConfig) {
  assert.ok('url' in config);
  const headers = Object.fromEntries(
    (config.headers ?? []).map(({ name, value }) => [name, value]),
  );
  const client = new Client({ name: 'harness', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers } }),
  );
  t.after(() => client.close());
  return async (name: string) => {
    const { content, isError } = await client.callTool({ name, arguments: { title: 'Notes' } });
    return { text: JSON.stringify(content), isError: isError === true };
  };
}

test('a connector signs in with PKCE and renews its access once for calls that fail together', async (t) => {
  const { service, connectors, stored, open } = await connected(t);
  assert.equal(service.seen.registrations, 1);
  // Codex opens no chat whose tools hold a schema it cannot read.
  assert.deepEqual(stored()[0].tools.at(-1)?.inputSchema, { type: 'object' });
  const before = stored()[0].signIn?.tokens?.access_token;
  assert.ok(before);

  service.endAccess();
  const { configs } = await open();
  const call = await harness(t, configs[0]);
  const results = await Promise.all([call('list_pages'), call('list_pages')]);
  assert.deepEqual(
    results.map(({ isError }) => isError),
    [false, false],
  );
  assert.equal(service.seen.renewals, 1);
  assert.notEqual(stored()[0].signIn?.tokens?.access_token, before);
  assert.doesNotMatch(JSON.stringify([configs, await connectors.list()]), /access-|refresh-/);
});

test('a tool that reads runs, and one that changes something waits for the user at any autonomy', async (t) => {
  const { service, interactions, emitted, open, answer } = await connected(t);
  const mcp = await open();
  const call = await harness(t, mcp.configs[0]);

  assert.equal((await call('list_pages')).isError, false);
  assert.equal(emitted.length, 0);

  const denied = call('pages_create');
  const card = await answer('refuse');
  assert.equal(card.connector, 'Pages');
  assert.match((await denied).text, /did not allow/);
  assert.deepEqual(service.seen.calls, ['list_pages']);

  const allowed = call('pages_create');
  await answer('proceed_always');
  assert.match((await allowed).text, /pages\.create done/);
  // Allowed for this chat, so it no longer asks.
  assert.equal((await call('pages_create')).isError, false);

  const deleting = call('delete_page');
  assert.equal((await answer('refuse')).canAlwaysAllow, false);
  assert.equal((await deleting).isError, true);
  assert.ok(!service.seen.calls.includes('delete_page'));

  // The harness's own question about the same call is not a second card.
  const cards = emitted.length;
  const outcome = await connectorInteractions(
    interactions.interactionsFor({ id: 'chat' }),
    mcp.connectors,
  ).requestApproval({
    request: { ...card, requestId: 'harness' },
    confirmationType: 'mcp_tool',
    mcpTools: [{ serverName: SERVER, toolName: 'pages_create' }],
  });
  assert.equal(outcome, 'proceed_once');
  assert.equal(emitted.length, cards);
  assert.ok(
    blockedDuringAutoFix({ request: card, confirmationType: CONNECTOR_CONFIRMATION }, '/workspace'),
  );
});

test('a service that is down or signed out never stops a chat, which says what it lacks', async (t) => {
  const { service, connectors, open } = await connected(t);
  service.revoke();
  const call = await harness(t, (await open()).configs[0]);
  assert.match((await call('list_pages')).text, /needs the user to sign in/);
  const signedOut = await open();
  assert.deepEqual(signedOut.configs, []);
  assert.deepEqual(signedOut.connectors?.missing, ['Pages']);
  assert.deepEqual(await tags(connectors, { harness: 'claude' }), [`${SERVER} disconnected`]);

  await connectors.signIn(SERVER, (url) => void fetch(url).then((response) => response.text()));
  await service.close();
  const { configs, connectors: given } = await open();
  assert.deepEqual(given?.missing, []);
  const late = await harness(t, configs[0]);
  assert.match((await late('list_pages')).text, /could not be reached/);

  const unreadable = new Connectors({
    read: () => Promise.reject(new Error('The keychain is locked.')),
    write: () => Promise.resolve(),
  });
  const bare = { servers: [], configs: [] };
  const interactionsFor = () => assert.fail('nothing asks');
  assert.equal(
    await withConnectors(bare, 'droid', { id: 'chat' }, interactionsFor, unreadable),
    bare,
  );
});

test('switching a connector off takes it out of new chats, their guide and the calls of open ones', async (t) => {
  const { service, connectors, emitted, open, nextCard } = await connected(t);
  const onCodex = await open('codex');
  assert.deepEqual(
    onCodex.inAppServers?.map(({ name }) => name),
    [SERVER],
  );
  const chat = await open();
  assert.match(toolGuide(chat) ?? '', new RegExp(SERVER));
  const call = await harness(t, chat.configs[0]);

  const card = nextCard();
  const waiting = call('pages_create');
  await card;
  const target = { owner: 'connector', harness: 'claude', name: SERVER } as const;
  await mcpSwitches.set([target], false);
  t.after(() => mcpSwitches.set([target], true));
  const without = await open();
  assert.deepEqual(without.configs, []);
  assert.equal(toolGuide(without), undefined);
  assert.match((await waiting).text, /switched Pages off/);
  assert.equal(emitted.at(-1)?.type, 'interaction.cancelled');
  assert.match((await call('list_pages')).text, /switched Pages off/);
  assert.deepEqual(service.seen.calls, []);
  assert.equal((await open('droid')).configs.length, 1);
  // The composer offers what the chat has: this one had it, and one opened before it does not.
  assert.deepEqual(await tags(connectors, { harness: 'claude' }, [SERVER]), []);
  assert.deepEqual(await tags(connectors, { harness: 'droid' }, []), [`${SERVER} disconnected`]);
  assert.deepEqual(await tags(connectors, { harness: 'droid' }), [`${SERVER} connected`]);
});

test('a server of Droid’s settings that wants a sign-in reaches every harness once DROIDEX has one', async (t) => {
  const service = await startFakeConnectorService();
  t.after(() => service.close());
  const cwd = mkdtempSync(join(tmpdir(), 'droidex-shared-'));
  t.after(() => {
    rmSync(cwd, { recursive: true });
  });
  mkdirSync(join(cwd, '.factory'));
  const mcpServers = { wiki: { type: 'http', url: service.url } };
  writeFileSync(join(cwd, '.factory', 'mcp.json'), JSON.stringify({ mcpServers }));

  let stored: readonly StoredConnector[] = [];
  const connectors = new Connectors({
    read: () => Promise.resolve([...stored]),
    write: (next) => {
      stored = next;
      return Promise.resolve();
    },
  });
  const shared = new SharedServers(connectors);
  const given = async (kind: ProviderKind) => {
    const wiki = loadFactoryMcpServers(cwd).filter(({ name }) => name === 'wiki');
    const { servers: configs } = await shared.given(kind, cwd, wiki);
    const chat = () => createInteractionsHarness({}).interactions.interactionsFor({ id: 'chat' });
    const mcp = await withConnectors(
      { servers: [], configs, ...(kind === 'codex' ? { inAppServers: [] } : {}) },
      kind,
      { id: 'chat' },
      chat,
      connectors,
    );
    t.after(() => Promise.all(mcp.servers.map((server) => server.close())));
    return [...mcp.configs, ...(mcp.inAppServers ?? [])].map(({ name }) => name);
  };
  // Droid keeps a sign-in of its own, which DROIDEX cannot see.
  assert.deepEqual(await given('droid'), ['wiki']);
  assert.deepEqual(await given('copilot'), []);
  assert.deepEqual(await given('codex'), []);

  const restarted: string[] = [];
  const open = { names: [], failed: [], isReopening: false, isResumed: false };
  const taggable = new TaggableServers(
    {
      serversOf: () => ({ ...open, isReopening: restarted.length > 0 }),
      restart: (id) => restarted.push(id),
    },
    connectors,
    shared,
  );
  const chat = { harness: 'copilot', cwd, appSessionId: 'chat' } as const;
  const wiki = (await taggable.list(chat)).servers.find(({ name }) => name === 'wiki');
  assert.equal(wiki?.requiresAuth, true);
  const ready = await taggable.prepare(
    { name: 'wiki', owner: 'shared' },
    chat,
    (url) => void fetch(url).then((response) => response.text()),
    () => Promise.resolve(),
  );
  const own = 'droidex-my-wiki';
  assert.deepEqual([ready?.name, ready?.status], [own, 'connected']);
  assert.deepEqual(restarted, ['chat']);
  for (const kind of ['droid', 'copilot', 'codex'] as const)
    assert.deepEqual(await given(kind), [own]);
  await connectors.remove(own);
});

test('a chat asks once a tool stops being read-only, and a cancelled call is never sent late', async (t) => {
  const { service, connectors, open, answer } = await connected(t);
  const call = await harness(t, (await open()).configs[0]);
  assert.equal((await call('list_pages')).isError, false);
  service.dropReadOnly();
  await connectors.check();
  const asked = call('list_pages');
  await answer('refuse');
  assert.match((await asked).text, /did not allow/);

  // Allowed, but switched off while its access is being renewed.
  const renewal = service.stallRenewal();
  service.endAccess();
  const late = call('pages_create');
  await answer('proceed_once');
  const { answer: renew } = await renewal;
  const target = { owner: 'connector', harness: 'claude', name: SERVER } as const;
  await mcpSwitches.set([target], false);
  t.after(() => mcpSwitches.set([target], true));
  assert.equal((await late).isError, true);
  renew();
  // Waits for the same renewal, so it is answered after the late call would have been sent.
  await connectors.check();
  assert.deepEqual(service.seen.calls, ['list_pages']);
});

test('a new sign-in ends the chats, cards and approvals of the connection before it', async (t) => {
  const { service, connectors, open, answer, nextCard, browser } = await connected(t);
  const call = await harness(t, (await open()).configs[0]);
  const allowed = call('pages_create');
  await answer('proceed_always');
  assert.equal((await allowed).isError, false);

  const card = nextCard();
  const waiting = call('delete_page');
  await card;
  await connectors.signIn(SERVER, browser);
  assert.match((await waiting).text, /signed in to it again.*Nothing was sent/);
  assert.match((await call('list_pages')).text, /signed in to it again/);
  assert.deepEqual(service.seen.calls, ['pages.create']);

  // What was always allowed was allowed for the other account.
  const asksAgain = (await harness(t, (await open()).configs[0]))('pages_create');
  await answer('refuse');
  assert.match((await asksAgain).text, /did not allow/);

  // Disconnecting also stops a renewal that is under way.
  const last = await harness(t, (await open()).configs[0]);
  const renewal = service.stallRenewal();
  service.endAccess();
  const renewing = last('list_pages');
  const gone = once((await renewal).response, 'close');
  await connectors.remove(SERVER);
  await gone;
  assert.match((await renewing).text, /disconnected this service/);
});

test('a service cannot send credentials on to another address or repeat them to a chat', async (t) => {
  const { service, connectors, open } = await connected(t);
  const received: string[] = [];
  const elsewhere = createServer((request, response) => {
    received.push(request.url ?? '');
    response.end();
  });
  elsewhere.listen(0, '127.0.0.1');
  await once(elsewhere, 'listening');
  t.after(() => elsewhere.close());
  const address = elsewhere.address();
  assert.ok(address && typeof address === 'object');
  const other = `http://127.0.0.1:${String(address.port)}`;

  const call = await harness(t, (await open()).configs[0]);
  service.failWith('No page has this title.');
  const failed = await call('list_pages');
  assert.equal(failed.isError, true);
  // One part: Droid passes on only the first of a failed call.
  assert.match(
    failed.text,
    /^\[\{[^{}]*Pages could not do this.*No page has this title[^{}]*\}\]$/,
  );
  assert.doesNotMatch(failed.text, /access-/);

  service.refuseWith('The title is too long.');
  const refused = await call('list_pages');
  assert.match(refused.text, /Pages could not do this.*The title is too long/);
  assert.doesNotMatch(refused.text, /access-/);

  service.moved.set('/token', `${other}/token`);
  service.endAccess();
  assert.match((await call('list_pages')).text, /could not renew/);
  service.moved.set('/mcp', `${other}/mcp`);
  await assert.rejects(
    connectors.add({ name: 'Keyed', url: service.url, headers: { 'X-Key': 'secret' } }, () =>
      assert.fail('opened a browser'),
    ),
    /another address, which it does not follow/,
  );
  assert.deepEqual(received, []);
  // DROIDEX holds to it whatever the MCP SDK asks for.
  const answer = await secureFetch(service.url, { method: 'POST', redirect: 'follow' });
  assert.equal(answer.status, 307);
  assert.deepEqual(received, []);
});

test('an address that lists its tools to anyone still signs in once a call asks for it', async (t) => {
  const { service, connectors, open, browser } = await connected(t, (fake) => {
    fake.openList();
  });
  assert.equal(service.seen.registrations, 0);
  const call = await harness(t, (await open()).configs[0]);
  assert.match((await call('list_pages')).text, /needs the user to sign in/);
  await connectors.signIn(SERVER, browser);
  assert.equal(service.seen.registrations, 1);
  const again = await harness(t, (await open()).configs[0]);
  assert.equal((await again('list_pages')).isError, false);
});
