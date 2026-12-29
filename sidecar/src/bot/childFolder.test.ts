import assert from 'node:assert/strict';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { git } from '../gitWorktrees.js';
import { homeToolHandlers } from './botTools.js';
import { fixture } from './childLaunchTestSupport.js';
import { ALLOW_ANY_FOLDER, ALLOW_FOLDER } from './commitments.js';

/** Bot that asks for new folders, one of the user's that is not in Git, and `chat_start` for a writer there. */
async function plainFolder(t: TestContext) {
  const f = await fixture(t);
  const { revision, ...delegation } = f.service.readRecord().delegation;
  await f.service.updateDelegation(revision, { ...delegation, anyFolder: false });
  // Not in the temporary folder, where Bot may work without asking.
  const folder = await realpath(await mkdtemp('/var/tmp/droidex-bot-folder-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const opened: (string | undefined)[] = [];
  const { create } = f.host;
  f.host.create = (command, ...rest) => {
    opened.push(command.cwd);
    return create(command, ...rest);
  };
  let sourceMessageId = 'm_first';
  const { chat_start: chatStart } = homeToolHandlers({
    service: f.service,
    children: f.launcher(),
    requireCurrent: () => undefined,
    turn: () => ({ deliveryId: 'turn', sourceMessageId, memoryRevision: 0 }),
  });
  assert.ok(chatStart);
  return {
    ...f,
    folder,
    opened,
    start: async (workspace = folder) =>
      (await chatStart({ ...f.input, workspace, kind: 'implement' })) as {
        decisionId?: string;
        delivery?: string;
      },
    nextMessage: () => {
      sourceMessageId = 'm_next';
    },
    workspaces: () => f.service.readRecord().delegation.workspaces,
  };
}

test('a child works in a folder outside Git itself, which DROIDEX already knows', async (t) => {
  const f = await plainFolder(t);
  f.host.knownFolders = () => Promise.resolve([f.folder]);
  assert.equal((await f.start()).delivery, 'delivered');
  assert.deepEqual(f.opened, [f.folder]);
  assert.deepEqual(await readdir(f.folder), []);
  assert.deepEqual(f.workspaces(), [f.dir, f.folder]);
});

test('a folder DROIDEX does not know is asked for once, and the user’s yes lets the same chat_start work', async (t) => {
  const f = await plainFolder(t);
  const { decisionId } = await f.start();
  assert.ok(decisionId);
  f.nextMessage();
  assert.equal((await f.start()).decisionId, decisionId);
  assert.deepEqual(f.opened, []);
  assert.deepEqual(f.workspaces(), [f.dir]);

  const yes = { kind: 'option', option: ALLOW_FOLDER } as const;
  await f.service.beginDecisionSettlement(decisionId, 0, { by: 'user', eventId: 'yes' }, yes);
  assert.equal((await f.start()).delivery, 'delivered');
  assert.deepEqual(f.opened, [f.folder]);
});

test('a folder the user wrote in a message is not asked for, and one it only begins is', async (t) => {
  const f = await plainFolder(t);
  await f.service.queueHomeMessage(`Tidy up ${f.folder}/old.`);
  assert.ok((await f.start()).decisionId);
  await f.service.queueHomeMessage(`Work in ${f.folder}.`);
  assert.equal((await f.start()).delivery, 'delivered');
});

test('the user’s yes to every folder ends the other questions, and stays until they turn it off', async (t) => {
  const f = await plainFolder(t);
  const other = await realpath(await mkdtemp('/var/tmp/droidex-bot-folder-'));
  t.after(() => rm(other, { recursive: true, force: true }));
  const { decisionId } = await f.start();
  await f.start(other);
  assert.ok(decisionId);
  const { revision, ...before } = f.service.readRecord().delegation;
  delete before.anyFolder;
  const yes = { kind: 'option', option: ALLOW_ANY_FOLDER } as const;
  await f.service.beginDecisionSettlement(decisionId, 0, { by: 'user', eventId: 'yes' }, yes);
  assert.deepEqual(f.workspaces(), [f.dir, f.folder]);
  assert.deepEqual(f.service.snapshot().decisions, []);

  await f.service.updateDelegation(revision + 1, before);
  assert.equal(f.service.readRecord().delegation.anyFolder, true);
  f.nextMessage();
  assert.equal((await f.start(other)).delivery, 'delivered');
  await f.service.updateDelegation(revision + 3, { ...before, anyFolder: false });
  assert.equal(f.service.readRecord().delegation.anyFolder, false);
});

test('a folder the user took from Bot is asked for, however well DROIDEX knows it', async (t) => {
  const f = await plainFolder(t);
  f.host.knownFolders = () => Promise.resolve([f.folder]);
  await f.service.allowFolder(f.folder, () => undefined);
  const { revision, ...delegation } = f.service.readRecord().delegation;
  await f.service.updateDelegation(revision, { ...delegation, workspaces: [f.dir] });
  assert.ok((await f.start()).decisionId);
  assert.deepEqual(f.opened, []);
  assert.deepEqual(f.workspaces(), [f.dir]);
});

test('a repository the user took from Bot stays out of reach through its worktrees', async (t) => {
  const f = await plainFolder(t);
  const worktree = join(f.folder, 'other');
  // Its link to the repository may be a relative path.
  const relativeLinks = ['-c', 'worktree.useRelativePaths=true'];
  await git(f.dir, [...relativeLinks, 'worktree', 'add', '-b', 'other', worktree]);
  f.host.knownFolders = () => Promise.resolve([worktree]);
  const { revision, ...delegation } = f.service.readRecord().delegation;
  await f.service.updateDelegation(revision, { ...delegation, workspaces: [f.folder] });
  assert.ok((await f.start(worktree)).decisionId);
  assert.deepEqual(f.opened, []);

  // Allowing it in Customize answers the question Bot asked.
  const now = f.service.readRecord().delegation;
  await f.service.updateDelegation(now.revision, { ...delegation, workspaces: [worktree] });
  assert.equal((await f.start(worktree)).delivery, 'delivered');
  assert.equal(f.service.readRecord().decisions.at(0)?.state, 'expired');
});
