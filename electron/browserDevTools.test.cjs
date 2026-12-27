const test = require('node:test');
const assert = require('node:assert/strict');
const { createBrowserDevTools } = require('./browserDevTools.cjs');

function setup({
  url = 'http://localhost:5191/app',
  isHostAppUrl = () => false,
  savedSecretsFor = () => [],
  outcome,
} = {}) {
  const commands = [];
  let debuggerCalls = 0;
  const dbg = {
    sendCommand: async (method, params) => {
      commands.push({ method, params });
      return outcome;
    },
  };
  const devTools = createBrowserDevTools({
    isHostAppUrl,
    runWithWebContentsDebugger: async (_contents, fn) => {
      debuggerCalls += 1;
      return fn(dbg);
    },
    savedSecretsFor,
  });
  const contents = { getURL: () => url };
  return { devTools, contents, commands, getDebuggerCalls: () => debuggerCalls };
}

test('evaluate rejects non-web schemes and host app URLs before attaching the debugger', async () => {
  for (const url of ['about:blank', 'file:///etc/hosts', 'chrome://settings']) {
    const { devTools, contents, getDebuggerCalls } = setup({ url });
    await assert.rejects(
      devTools.evaluate(
        contents,
        'return 1',
        () => {},
        () => {},
      ),
      /Developer tools work only on web pages\./,
    );
    assert.equal(getDebuggerCalls(), 0);
  }

  const { devTools, contents, getDebuggerCalls } = setup({
    url: 'http://127.0.0.1:5173/',
    isHostAppUrl: (candidate) => candidate.includes('5173'),
  });
  await assert.rejects(
    devTools.evaluate(
      contents,
      'return 1',
      () => {},
      () => {},
    ),
    /Developer tools work only on web pages\./,
  );
  assert.equal(getDebuggerCalls(), 0);
});

test('evaluate respects stillWanted before invoking onRun or running the script', async () => {
  const { devTools, contents, commands } = setup({
    outcome: { result: { value: ['1', 1] } },
  });
  let ran = 0;

  await assert.rejects(
    devTools.evaluate(
      contents,
      'return 1',
      () => {
        throw new Error('The browser page did not finish in time.');
      },
      () => {
        ran += 1;
      },
    ),
    /did not finish in time/,
  );
  assert.equal(ran, 0);
  assert.equal(commands.length, 0);
});

test('evaluate redacts saved login secrets without corrupting JSON keys or short substrings', async () => {
  const secret = 'p@ss"w\\ord$1';
  const payload = JSON.stringify({
    id: 42,
    valid: true,
    role: 'administrator',
    shortUser: 'id',
    user: 'alice@example.com',
    password: secret,
    embedded: `pw=${secret}`,
  });
  const ok = setup({
    url: 'https://login.example.com/signin',
    savedSecretsFor: () => ['id', 'admin', 'alice@example.com', secret, ''],
    outcome: { result: { value: [payload, payload.length] } },
  });

  const value = await ok.devTools.evaluate(
    ok.contents,
    'return {}',
    () => {},
    () => {},
  );
  assert.equal(
    value,
    '{"id":42,"valid":true,"role":"administrator","shortUser":"[redacted]","user":"[redacted]","password":"[redacted]","embedded":"pw=[redacted]"}',
  );

  const truncatedPayload = `{"id":1,"password":"${JSON.stringify(secret).slice(1, -1)}","pad":"${'x'.repeat(4_000)}`;
  const cut = setup({
    url: 'https://login.example.com/signin',
    savedSecretsFor: () => ['id', secret],
    outcome: { result: { value: [truncatedPayload.slice(0, 4_000), truncatedPayload.length] } },
  });
  const cutValue = await cut.devTools.evaluate(
    cut.contents,
    'return {}',
    () => {},
    () => {},
  );
  assert.ok(cutValue.startsWith('{"id":1,"password":"[redacted]","pad":"'));

  const thrown = setup({
    url: 'https://login.example.com/signin',
    savedSecretsFor: () => ['id', secret],
    outcome: {
      exceptionDetails: { exception: { description: `Error: leaked ${secret}\n    at eval` } },
    },
  });
  await assert.rejects(
    thrown.devTools.evaluate(
      thrown.contents,
      'throw new Error()',
      () => {},
      () => {},
    ),
    /^Error: The script failed: Error: leaked \[redacted\]$/,
  );
});
