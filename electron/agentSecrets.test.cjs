const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createAgentSecrets } = require('./agentSecrets.cjs');
const { registerAgentSecretsIpc } = require('./agentSecretsIpc.cjs');

const CANARY = 'canary-7f3a9c1e-never-leaves-main';

// The vault, its IPC handlers as the main window calls them, and one sidecar
// run. Everything the renderer receives and every sidecar message is recorded.
function setup(t, { backend = 'keychain' } = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-secrets-test-'));
  t.after(() => fs.promises.rm(userData, { recursive: true, force: true, maxRetries: 5 }));
  const safeStorage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => backend,
    encryptString: (text) => Buffer.from(text).reverse(),
    decryptString: (bytes) => Buffer.from(bytes).reverse().toString(),
  };
  const toRenderer = [];
  const agentSecrets = createAgentSecrets({
    browserLogins: () => ({ revoke: () => undefined }),
    app: { getPath: () => userData },
    safeStorage,
    notifyChanged: () => toRenderer.push('secrets-changed'),
  });
  const handlers = new Map();
  const mainWindow = { webContents: {} };
  registerAgentSecretsIpc({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    assertRenderer: (event) => {
      if (event.sender !== mainWindow.webContents) throw new Error('rejected');
    },
    agentSecrets,
  });
  const renderer = async (channel, payload) => {
    const answer = await handlers.get(channel)({ sender: mainWindow.webContents }, payload);
    toRenderer.push(answer);
    return answer;
  };

  const toSidecar = [];
  const run = { ended: false };
  let nextId = 0;
  const sidecar = (op) =>
    new Promise((resolve) => {
      const id = `m${nextId++}`;
      agentSecrets.handleSidecarMessage(
        { type: 'secrets.request', id, op },
        (message) => {
          toSidecar.push(message);
          if (message.id === id) resolve(message);
        },
        () => run.ended,
      );
    });
  return { userData, agentSecrets, renderer, sidecar, toRenderer, toSidecar, run };
}

async function saveSecret({ renderer, sidecar }, name, requestId = `paste-${name}`) {
  await sidecar({
    kind: 'open-request',
    requestId,
    appSessionId: 'a',
    name,
    label: 'A token',
    service: 'other',
    reason: 'r',
  });
  assert.deepEqual(await renderer('secrets-submit', { requestId, value: CANARY }), { ok: true });
}

test('a run gets the values once, only after the user approves it, and nothing else carries them', async (t) => {
  const env = setup(t);
  await saveSecret(env, 'GITHUB_TOKEN');
  const run = {
    kind: 'open-run',
    requestId: 'run-1',
    appSessionId: 'a',
    argv: ['gh'],
    resolvedPath: '/usr/bin/gh',
    secrets: ['GITHUB_TOKEN'],
    cwd: '/tmp',
  };
  assert.equal((await env.sidecar(run)).ok, true);

  const early = await env.sidecar({ kind: 'take-values', requestId: 'run-1' });
  assert.equal(early.ok, false);

  assert.deepEqual(await env.renderer('secrets-approve', { requestId: 'run-1' }), { ok: true });
  const taken = await env.sidecar({ kind: 'take-values', requestId: 'run-1' });
  assert.deepEqual(taken.result, { values: { GITHUB_TOKEN: CANARY } });
  assert.equal((await env.sidecar({ kind: 'take-values', requestId: 'run-1' })).ok, false);

  const [secret] = await env.renderer('secrets-list');
  assert.equal(typeof secret.lastUsedAt, 'number');
  const decisions = env.toSidecar.filter((message) => message.type === 'secrets.decision');
  assert.deepEqual(
    decisions.map((message) => message.decision),
    [{ kind: 'granted', name: 'GITHUB_TOKEN' }, { kind: 'approved' }],
  );
  const others = env.toSidecar.filter((message) => message !== taken);
  assert.ok(
    !JSON.stringify(others).includes(CANARY),
    'a value reached the sidecar outside take-values',
  );
  assert.ok(!JSON.stringify(env.toRenderer).includes(CANARY), 'a value reached the renderer');
  const vault = fs.readFileSync(path.join(env.userData, 'agent-secrets.bin'));
  assert.ok(!vault.toString().includes(CANARY), 'the vault was written unencrypted');
});

test('a key connects to a site only after the user allows it, and deleting the site ends it', async (t) => {
  t.mock.method(http.Server.prototype, 'listen', function (_port, _host, listening) {
    this.address = () => ({ port: 4100 });
    listening();
    return this;
  });
  const env = setup(t);
  await saveSecret(env, 'ACME_KEY');
  const open = (requestId) =>
    env.sidecar({
      kind: 'open-connection',
      requestId,
      appSessionId: 'a',
      name: 'ACME_KEY',
      url: 'https://api.acme.test/v1',
    });
  assert.equal((await open('use-1')).result.settings, null);
  assert.equal((await env.sidecar({ kind: 'take-connection', requestId: 'use-1' })).ok, false);

  assert.deepEqual(await env.renderer('secrets-approve', { requestId: 'use-1' }), { ok: true });
  const taken = await env.sidecar({ kind: 'take-connection', requestId: 'use-1' });
  assert.equal(taken.result.settings.baseUrl, 'http://127.0.0.1:4100/api.acme.test/v1');
  assert.deepEqual((await open('use-2')).result.settings, taken.result.settings);

  const [{ id, usedWith }] = await env.agentSecrets.list();
  await env.renderer('secrets-disconnect', { id, origin: usedWith[0] });
  assert.equal((await open('use-3')).result.settings, null);

  // Approved for one secret, never for another saved under its name since.
  await env.renderer('secrets-approve', { requestId: 'use-3' });
  await env.renderer('secrets-remove', { id });
  await saveSecret(env, 'ACME_KEY', 'paste-again');
  assert.equal((await env.sidecar({ kind: 'take-connection', requestId: 'use-3' })).ok, false);
  assert.doesNotMatch(JSON.stringify([env.toSidecar, env.toRenderer]), new RegExp(CANARY));
});

test('nothing is stored when the keychain falls back to basic_text', async (t) => {
  const env = setup(t, { backend: 'basic_text' });
  assert.equal((await env.renderer('secrets-available')).ok, false);
  await env.sidecar({
    kind: 'open-request',
    requestId: 'r',
    appSessionId: 'a',
    name: 'NPM_TOKEN',
    label: 'A token',
    service: 'npm',
    reason: 'r',
  });
  const answer = await env.renderer('secrets-submit', { requestId: 'r', value: CANARY });
  assert.equal(answer.ok, false);
  assert.match(answer.error, /keychain/);
  assert.equal(fs.existsSync(path.join(env.userData, 'agent-secrets.bin')), false);
});

test('a name is saved once, and a run may only name saved secrets', async (t) => {
  const env = setup(t);
  await env.sidecar({
    kind: 'open-request',
    requestId: 'second',
    appSessionId: 'b',
    name: 'API_KEY',
    label: 'A token',
    service: 'other',
    reason: 'r',
  });
  await saveSecret(env, 'API_KEY');
  const again = await env.sidecar({
    kind: 'open-request',
    requestId: 'third',
    appSessionId: 'c',
    name: 'API_KEY',
    label: 'A token',
    service: 'other',
    reason: 'r',
  });
  assert.equal(again.result.exists, true);
  // A card opened before the first paste cannot save a second API_KEY.
  assert.equal(
    (await env.renderer('secrets-submit', { requestId: 'second', value: 'another-value' })).ok,
    false,
  );
  assert.equal((await env.renderer('secrets-list')).length, 1);

  const unknown = await env.sidecar({
    kind: 'open-run',
    requestId: 'run',
    appSessionId: 'a',
    argv: ['curl'],
    resolvedPath: '/usr/bin/curl',
    secrets: ['OTHER_KEY'],
    cwd: '/tmp',
  });
  assert.equal(unknown.ok, false);
});

test('the Figma card leaves a FIGMA_TOKEN an agent saved for another use alone', async (t) => {
  const env = setup(t);
  await saveSecret(env, 'FIGMA_TOKEN');
  const card = await env.renderer('secrets-ask-figma');
  const answer = await env.renderer('secrets-submit', {
    requestId: card.requestId,
    value: 'figd_new-token',
  });
  assert.equal(answer.ok, false);
  assert.match(answer.error, /another use/);
  assert.equal(await env.agentSecrets.valueFor('figma'), null);
  assert.equal(await env.agentSecrets.valueFor('other'), CANARY);
});

test('the Figma card the app opens saves a token main reads, and replaces a refused one', async (t) => {
  const env = setup(t);
  assert.equal(await env.agentSecrets.valueFor('figma'), null);
  const card = await env.renderer('secrets-ask-figma');
  assert.deepEqual(
    { ...card, requestId: undefined },
    {
      requestId: undefined,
      name: 'FIGMA_TOKEN',
      label: 'Figma token',
      service: 'figma',
      reason: '',
      saved: [],
    },
  );
  // The card answers what the renderer asked for, and holds no value.
  assert.equal(JSON.stringify(card).includes(CANARY), false);
  assert.deepEqual(
    await env.renderer('secrets-submit', { requestId: card.requestId, value: 'figd_first-token' }),
    { ok: true },
  );
  assert.equal(await env.agentSecrets.valueFor('figma'), 'figd_first-token');

  const again = await env.renderer('secrets-ask-figma');
  assert.deepEqual(
    await env.renderer('secrets-submit', {
      requestId: again.requestId,
      value: 'figd_second-token',
    }),
    { ok: true },
  );
  assert.equal(await env.agentSecrets.valueFor('figma'), 'figd_second-token');
  const saved = await env.renderer('secrets-list');
  assert.deepEqual(
    saved.map((secret) => [secret.name, secret.service]),
    [['FIGMA_TOKEN', 'figma']],
  );

  // A card closed unanswered is gone from main.
  const left = await env.renderer('secrets-ask-figma');
  assert.deepEqual(await env.renderer('secrets-decline', { requestId: left.requestId }), {
    ok: true,
  });
  assert.equal(
    (await env.renderer('secrets-submit', { requestId: left.requestId, value: 'figd_third-token' }))
      .ok,
    false,
  );
});

test('cancel is idempotent, and a request outlives neither a cancel nor its sidecar run', async (t) => {
  const env = setup(t);
  await env.sidecar({
    kind: 'open-request',
    requestId: 'r1',
    appSessionId: 'a',
    name: 'TOKEN_A',
    label: 'A token',
    service: 'other',
    reason: 'r',
  });
  assert.equal((await env.sidecar({ kind: 'cancel', requestId: 'r1' })).ok, true);
  assert.equal((await env.sidecar({ kind: 'cancel', requestId: 'r1' })).ok, true);
  assert.equal(
    (await env.renderer('secrets-submit', { requestId: 'r1', value: CANARY })).ok,
    false,
  );

  await env.sidecar({
    kind: 'open-request',
    requestId: 'r2',
    appSessionId: 'a',
    name: 'TOKEN_B',
    label: 'A token',
    service: 'other',
    reason: 'r',
  });
  env.run.ended = true;
  assert.equal((await env.renderer('secrets-decline', { requestId: 'r2' })).ok, false);
  assert.equal(env.toSidecar.filter((message) => message.type === 'secrets.decision').length, 0);
});

/** Points Codex at a config.toml of the test's own for the rest of the test. */
function codexConfigFile(t) {
  const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-codex-home-'));
  t.after(() => fs.rmSync(codexHome, { recursive: true, force: true }));
  const previousHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codexHome;
  t.after(() => {
    if (previousHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousHome;
  });
  return path.join(codexHome, 'config.toml');
}

test('connecting Codex puts its token only in config.toml, for secrets and chats, and disconnecting voids its approved run', async (t) => {
  const env = setup(t);
  const configFile = codexConfigFile(t);
  const own = 'model = "o5"\n\n[mcp_servers.other]\ncommand = "x"';
  fs.writeFileSync(configFile, own);

  await env.sidecar({ kind: 'outside-watch' });
  assert.deepEqual(await env.renderer('secrets-clients-connect', { harness: 'codex' }), {
    ok: true,
  });
  const config = fs.readFileSync(configFile, 'utf8');
  const tables = [
    ...config.matchAll(
      /\[mcp_servers\.(.+)\]\nurl = "(.+)"\nhttp_headers = \{ Authorization = "Bearer (.+)" \}/g,
    ),
  ].map(([, name, address, bearer]) => ({ name, address, bearer }));
  const [{ address: url, bearer: token }] = tables;
  assert.deepEqual(
    tables.map(({ name, address, bearer }) => [name, new URL(address).pathname, bearer]),
    [
      ['droidex-secrets', '/mcp', token],
      ['droidex-chats', '/sessions', token],
    ],
  );
  assert.ok(config.startsWith(own));
  assert.deepEqual(env.toSidecar.at(-1), {
    type: 'secrets.outside',
    port: Number(new URL(url).port),
  });
  assert.ok(!JSON.stringify(env.toRenderer).includes(token));
  const clientsFile = fs.readFileSync(path.join(env.userData, 'agent-secret-clients.bin'));
  assert.ok(!Buffer.from(clientsFile).reverse().toString().includes(token));

  const identify = async (presented) =>
    (await env.sidecar({ kind: 'identify-client', token: presented })).result.client;
  const client = await identify(token);
  assert.equal(client.name, 'Codex');
  assert.equal(client.chatAccess, 'none');
  assert.equal(await identify(`${token.slice(0, -1)}x`), null);

  await saveSecret(env, 'GH_TOKEN');
  const run = {
    kind: 'open-run',
    requestId: 'outside-run',
    clientId: client.id,
    argv: ['gh'],
    resolvedPath: '/usr/bin/gh',
    secrets: ['GH_TOKEN'],
    cwd: '/tmp',
  };
  assert.equal((await env.sidecar(run)).ok, true);
  assert.equal((await env.renderer('secrets-approve', { requestId: 'outside-run' })).ok, true);

  assert.equal((await env.renderer('secrets-clients-disconnect', { harness: 'codex' })).ok, true);
  assert.equal((await env.sidecar({ kind: 'take-values', requestId: 'outside-run' })).ok, false);
  assert.equal(await identify(token), null);
  assert.equal((await env.sidecar({ ...run, requestId: 'after' })).ok, false);
  assert.equal(fs.readFileSync(configFile, 'utf8'), `${own}\n`);
  const pushed = env.toSidecar.filter((message) => message.type !== 'secrets.result');
  assert.deepEqual(pushed.slice(-2), [
    { type: 'secrets.client-revoked', clientId: client.id },
    { type: 'secrets.outside', port: null },
  ]);
});

test("an agent's chat access starts at none, is the user's to set, and survives connecting again", async (t) => {
  const env = setup(t);
  const configFile = codexConfigFile(t);
  await env.sidecar({ kind: 'outside-watch' });
  const connect = async () => {
    assert.equal((await env.renderer('secrets-clients-connect', { harness: 'codex' })).ok, true);
    const [, token] = /Bearer (.+)" \}/.exec(fs.readFileSync(configFile, 'utf8'));
    return token;
  };
  const identify = async (token) =>
    (await env.sidecar({ kind: 'identify-client', token })).result.client;
  const setAccess = (harness, chatAccess) =>
    env.renderer('secrets-clients-set-chat-access', { harness, chatAccess });

  const first = await connect();
  assert.equal((await identify(first)).chatAccess, 'none');
  assert.equal((await setAccess('codex', 'everything')).ok, false);
  assert.equal((await setAccess('claude', 'low')).ok, false);
  assert.equal((await setAccess('codex', 'medium')).ok, true);
  const client = await identify(first);
  assert.equal(client.chatAccess, 'medium');
  assert.deepEqual(env.toSidecar.at(-2), {
    type: 'secrets.client-chat-access',
    clientId: client.id,
    chatAccess: 'medium',
  });
  const [listed] = (await env.renderer('secrets-clients-list')).agents;
  assert.equal(listed.chatToolsInstalled, true);
  const beforeRestart = env.toSidecar.length;
  await env.sidecar({ kind: 'outside-watch' });
  assert.deepEqual(env.toSidecar[beforeRestart], {
    type: 'secrets.client-chat-access',
    clientId: client.id,
    chatAccess: 'medium',
  });

  const second = await connect();
  assert.equal(await identify(first), null);
  assert.equal((await identify(second)).chatAccess, 'medium');
});
