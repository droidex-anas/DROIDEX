import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { McpServerConfig } from '@factory/droid-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ProviderKind } from '@droidex/protocol';

import { mcpSwitches } from '../mcpSwitches.js';
import { blockedDuringAutoFix } from '../projects/gateApproval.js';
import { startFakeConnectorService } from '../testing/fakeConnectorService.js';
import { createInteractionsHarness } from '../testing/sessionInteractionsSupport.js';
import { toolGuide } from '../toolGuide.js';
import { connectorInteractions } from './chatConnectors.js';
import { withConnectors } from './connectorGateway.js';
import { CONNECTOR_CONFIRMATION } from './connectorPolicy.js';
import { Connectors } from './Connectors.js';
import type { StoredConnector } from './connectorsFile.js';

const SERVER = 'droidex-my-pages';

/** A signed-in connector to a fake service, and a chat at full autonomy to give it to. */
async function connected(t: TestContext) {
  const service = await startFakeConnectorService();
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
  return { service, connectors, interactions, emitted, open, answer, stored: () => stored };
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
  const { service, open } = await connected(t);
  const onCodex = await open('codex');
  assert.deepEqual(
    onCodex.inAppServers?.map(({ name }) => name),
    [SERVER],
  );
  const chat = await open();
  assert.match(toolGuide(chat) ?? '', new RegExp(SERVER));
  const call = await harness(t, chat.configs[0]);

  const target = { owner: 'connector', harness: 'claude', name: SERVER } as const;
  await mcpSwitches.set([target], false);
  t.after(() => mcpSwitches.set([target], true));
  const without = await open();
  assert.deepEqual(without.configs, []);
  assert.equal(toolGuide(without), undefined);
  assert.match((await call('list_pages')).text, /switched Pages off/);
  assert.deepEqual(service.seen.calls, []);
  assert.equal((await open('droid')).configs.length, 1);
});
