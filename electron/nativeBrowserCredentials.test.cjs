const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createNativeBrowserCredentials } = require('./nativeBrowserCredentials.cjs');

const SITE = 'https://site.example';

// The login store over a page that shows a sign-in form and records what fills it.
function setup(t) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-logins-test-'));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const credentials = createNativeBrowserCredentials({
    app: { getPath: () => userData },
    appName: 'DROIDEX',
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (text) => Buffer.from(text).reverse(),
      decryptString: (bytes) => Buffer.from(bytes).reverse().toString(),
    },
    dialog: {},
    getMainWindow: () => null,
  });
  const filled = [];
  let loads;
  const page = (origin = SITE, beforeFill = () => {}) => ({
    on: (_event, listener) => (loads = listener),
    getURL: () => `${origin}/login`,
    isDestroyed: () => false,
    executeJavaScriptInIsolatedWorld: async (_world, [{ code }]) => {
      if (!code.includes('"password":')) return { ok: true };
      await beforeFill();
      filled.push(origin);
      return { ok: true, filled: 'password' };
    },
  });
  const file = path.join(userData, 'browser-credentials.enc');
  return { credentials, page, filled, file, loadAgain: () => loads() };
}

const soon = () => Date.now() + 5_000;

test('an agent gets a saved login filled only after a yes, for that browser, site and once', async (t) => {
  const { credentials, page, filled } = setup(t);
  const { logins, fillForAgent } = credentials;
  logins.save(SITE, { username: 'me', password: 'pass word' });

  assert.deepEqual(await fillForAgent(page(), 'b1', soon()), { origin: SITE, saved: true });
  assert.deepEqual(filled, []);

  logins.allow({ browserSessionId: 'b1', origin: SITE });
  assert.ok(await fillForAgent(page(), 'b2', soon()), 'another browser still asks');
  assert.ok(await fillForAgent(page('https://other.example'), 'b1', soon()), 'another site too');
  assert.equal(await fillForAgent(page(), 'b1', soon()), undefined);
  assert.deepEqual(filled, [SITE]);
  assert.ok(await fillForAgent(page(), 'b1', soon()), 'the yes was used');
  assert.deepEqual(credentials.savedSecretsFor(`${SITE}/x`).slice(0, 2), ['me', 'pass word']);
});

test('a yes is taken back when its turn stops before the login is used', async (t) => {
  const { credentials, page, filled } = setup(t);
  credentials.logins.save(SITE, { username: 'me', password: 'pass word' });
  credentials.logins.allow({ requestId: 'r1', browserSessionId: 'b1', origin: SITE });
  credentials.logins.revoke('r1');
  assert.ok(await credentials.fillForAgent(page(), 'b1', soon()));
  assert.deepEqual(filled, []);
});

test('a page gets either scripts or a login until it loads again', async (t) => {
  const { credentials, page, filled, loadAgain } = setup(t);
  credentials.logins.save(SITE, { username: 'me', password: 'pass word', always: true });
  const login = page();
  await credentials.runScript(login, async () => loadAgain());
  await assert.rejects(credentials.fillForAgent(login, 'b1', soon()), /A script ran/);
  await credentials.autofill(login);
  assert.deepEqual(filled, []);

  loadAgain();
  await credentials.fillForAgent(login, 'b1', soon());
  assert.deepEqual(filled, [SITE]);
  await assert.rejects(
    credentials.runScript(login, () => assert.fail('it ran')),
    /Scripts are off/,
  );
});

test('a login that lands on the page after a navigation keeps scripts off it', async (t) => {
  const { credentials, page, loadAgain } = setup(t);
  credentials.logins.save(SITE, { username: 'me', password: 'pass word', always: true });
  const script = () => credentials.runScript(login, () => assert.fail('it ran'));
  const login = page(SITE, async () => {
    loadAgain();
    await assert.rejects(script(), /Scripts are off/);
  });
  await credentials.fillForAgent(login, 'b1', soon());
  await assert.rejects(script(), /Scripts are off/);
});

test('"always" is believed only as sealed for its own site', async (t) => {
  const { credentials, page, filled, file } = setup(t);
  const { logins, fillForAgent } = credentials;
  logins.save(SITE, { username: 'me', password: 'pass word' });
  logins.setAlways({ origin: SITE, always: true });
  assert.equal(await fillForAgent(page(), 'b1', soon()), undefined);
  assert.deepEqual(filled, [SITE]);

  const [row] = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify([{ ...row, origin: 'https://evil.example' }]));
  const answer = await fillForAgent(page('https://evil.example'), 'b1', soon());
  assert.deepEqual(answer, { origin: 'https://evil.example', saved: false });
  assert.deepEqual(filled, [SITE]);
  assert.deepEqual(logins.list(), []);
});
