import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { botCodexHome } from './botCodexHome.js';

async function isolate(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'droidex-bot-codex-home-'));
  const saved = {
    CODEX_HOME: process.env.CODEX_HOME,
    DROIDEX_USER_DATA_DIR: process.env.DROIDEX_USER_DATA_DIR,
  };
  t.after(async () => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  process.env.DROIDEX_USER_DATA_DIR = join(root, 'droidex');
  return root;
}

test("a Bot chat's Codex home shares the user's login and its write lock, and none of their rules", async (t) => {
  const root = await isolate(t);
  for (const account of ['first', 'second']) {
    const user = join(root, account);
    await mkdir(join(user, 'rules'), { recursive: true });
    await writeFile(join(user, 'auth.json'), `{"account":"${account}"}`);
    await writeFile(join(user, 'rules', 'default.rules'), 'prefix_rule(pattern=["git"])');
    await writeFile(join(user, 'hooks.json'), '{}');
    process.env.CODEX_HOME = user;

    // Chats that open at once all get the same home.
    const [home] = await Promise.all([botCodexHome(), botCodexHome(), botCodexHome()]);
    assert.deepEqual((await readdir(home)).sort(), ['auth.json', 'auth.lock']);
    assert.equal(await readFile(join(home, 'auth.json'), 'utf8'), `{"account":"${account}"}`);
    // Codex locks auth.lock in its home to write auth.json, so both homes take one lock.
    assert.equal(await readlink(join(home, 'auth.lock')), join(user, 'auth.lock'));
  }
});
