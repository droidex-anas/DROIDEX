import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { ExpiredDroidLoginError, hasDroidLogin, readDroidLogin } from './droidLogin.js';

// The key outlives each test as it does in the app, so every test seals with a
// key of its own and its first read always asks Windows.
function keyring(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'droid-login-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.factory'));
  let stored: string | undefined;
  let reads = 0;
  return {
    home,
    reads: () => reads,
    signIn(accessToken: string) {
      const key = randomBytes(32);
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const login = JSON.stringify({ access_token: accessToken, active_organization_id: 'org' });
      const ciphertext = Buffer.concat([cipher.update(login, 'utf8'), cipher.final()]);
      writeFileSync(
        join(home, '.factory', 'auth.v2.keyring'),
        [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString('base64')).join(':'),
      );
      stored = key.toString('base64');
    },
    removeKey() {
      stored = undefined;
    },
    read: () =>
      readDroidLogin(home, {
        platform: 'win32',
        readWindowsKey: async () => {
          reads += 1;
          if (!stored) throw new Error('no credential');
          return stored;
        },
      }),
  };
}

test('a Windows keyring login is found and its key read once', async (t) => {
  const login = keyring(t);
  assert.equal(hasDroidLogin(login.home), false);
  login.signIn('first');
  assert.equal(hasDroidLogin(login.home), true);

  const expected = { accessToken: 'first', organizationId: 'org' };
  assert.deepEqual(await login.read(), expected);
  assert.deepEqual(await Promise.all([login.read(), login.read()]), [expected, expected]);
  assert.equal(login.reads(), 1);
});

test('signing in again with a new key reads it once for every waiting caller', async (t) => {
  const login = keyring(t);
  login.signIn('first');
  await login.read();
  login.signIn('second');

  const read = await Promise.all([login.read(), login.read()]);
  assert.deepEqual(
    read.map(({ accessToken }) => accessToken),
    ['second', 'second'],
  );
  assert.equal(login.reads(), 2);
});

test('a missing Windows credential fails the read and is asked for again', async (t) => {
  const login = keyring(t);
  login.signIn('first');
  login.removeKey();
  await assert.rejects(login.read(), /Droid login could not be read/);
  assert.equal(login.reads(), 1);

  login.signIn('second');
  assert.equal((await login.read()).accessToken, 'second');
  assert.equal(login.reads(), 2);
});

test('an expired keyring login asks for a renewal', async (t) => {
  const login = keyring(t);
  const payload = Buffer.from(JSON.stringify({ exp: 1 })).toString('base64url');
  login.signIn(`header.${payload}.signature`);
  await assert.rejects(login.read(), ExpiredDroidLoginError);
});
