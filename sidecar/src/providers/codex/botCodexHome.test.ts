import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { botCodexHome } from './botCodexHome.js';

test("a Bot chat's Codex home shares the user's login and none of their rules", async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'droidex-bot-codex-home-'));
  const saved = { codex: process.env.CODEX_HOME, data: process.env.DROIDEX_USER_DATA_DIR };
  t.after(async () => {
    if (saved.codex === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = saved.codex;
    if (saved.data === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = saved.data;
    await rm(root, { recursive: true, force: true });
  });
  process.env.DROIDEX_USER_DATA_DIR = join(root, 'droidex');
  for (const account of ['first', 'second']) {
    const user = join(root, account);
    await rm(user, { recursive: true, force: true });
    await mkdir(join(user, 'rules'), { recursive: true });
    await writeFile(join(user, 'auth.json'), `{"account":"${account}"}`);
    await writeFile(join(user, 'rules', 'default.rules'), 'prefix_rule(pattern=["git"])');
    await writeFile(join(user, 'hooks.json'), '{}');
    process.env.CODEX_HOME = user;

    const home = await botCodexHome();
    assert.deepEqual(await readdir(home), ['auth.json']);
    assert.equal(await readFile(join(home, 'auth.json'), 'utf8'), `{"account":"${account}"}`);
  }
});
