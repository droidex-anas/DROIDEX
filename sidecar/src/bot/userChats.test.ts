import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { prepareSessionFirstTurn } from '../canvas/canvasSessionCreate.js';
import { CanvasWorkspace } from '../canvas/CanvasWorkspace.js';
import { canonicalPath } from '../filesystemPaths.js';
import { git } from '../gitWorktrees.js';
import { canvasRoot, quietBuilds } from '../testing/canvasStorageSupport.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { createSessionManagerTestContext } from '../testing/sessionManagerTestContext.js';
import { userChatStarter } from './userChats.js';

test('Bot starts a chat or Design session of the user’s own', async (t) => {
  const workspace = await CanvasWorkspace.open(await canvasRoot(t), quietBuilds(), {
    isChatKnown: () => true,
    isScopeActive: () => false,
    bindScopeCanvas: () => undefined,
  });
  t.after(() => workspace.close());
  const h = createSessionManagerTestContext({
    beforeFirstTurn: (session, clientRef, canvas, admission) =>
      prepareSessionFirstTurn(
        session,
        { clientRef, canvas },
        h.manager.chatLaunches,
        () => Promise.resolve(workspace),
        () => undefined,
        admission,
      ),
  });
  t.after(() => h.dispose());
  const opened = mkdtempSync(join(h.home, 'shop-'));
  t.mock.method(h.manager.chatOrganization, 'workspaces', () => [opened]);
  const shop = canonicalPath(opened);
  t.mock.method(h.manager, 'chatProviderCatalog', () =>
    Promise.resolve([{ provider: 'droid', readiness: 'ready', models: [] }]),
  );
  const start = userChatStarter(h.manager, () => Promise.resolve(workspace));
  const open = (chat: Partial<Parameters<typeof start>[0]>, id: string) => {
    h.runtime.createQueue.push(new FakeFactorySession(id, {}, h.calls));
    return start(
      {
        title: 'Pricing page',
        prompt: 'Three plans',
        login: { provider: 'droid' },
        autonomy: 'low',
        ...chat,
      },
      'Scout',
      () => undefined,
    );
  };

  const chat = await open({ title: 'Hello', autonomy: 'medium' }, 'plain');
  const plain = h.manager.sessionSummary(chat.sessionId);
  assert.deepEqual(
    [plain?.sessionPurpose, plain?.workspaceKind, plain?.autonomy, plain?.startedBy],
    ['chat', 'none', 'medium', undefined],
  );
  assert.equal(workspace.attachedCanvasId(chat.sessionId), null);

  const { sessionId } = await open({ canvas: {} }, 'first');
  const session = h.manager.sessionSummary(sessionId);
  assert.equal(session?.sessionPurpose, 'design');
  // Only the user's own chats have none, and only those show in the sidebar.
  assert.equal(session.startedBy, undefined);
  const canvasId = workspace.attachedCanvasId(sessionId);
  assert.deepEqual(
    workspace.listCanvases().map((canvas) => [canvas.canvasId, canvas.name]),
    [[canvasId, 'Pricing page']],
  );

  await assert.rejects(
    open({ canvas: { name: 'Logo' } }, 'none'),
    /No canvas has that name.*Pricing page/,
  );
  // The sidebar would not show it there.
  await assert.rejects(open({ folder: h.home }, 'none'), /is not open in the user’s sidebar/);
  const worktree = { branch: 'darker' };
  await assert.rejects(open({ worktree }, 'none'), /give folder/);
  await assert.rejects(open({ folder: shop, worktree }, 'none'), /is not in a Git repository/);
  h.runtime.createQueue.length = 0;
  const again = await open(
    { title: 'Pricing, darker', canvas: { name: 'pricing page' }, folder: shop },
    'second',
  );
  assert.equal(h.manager.sessionSummary(again.sessionId)?.cwd, shop);
  assert.equal(workspace.attachedCanvasId(again.sessionId), canvasId);
  assert.equal(workspace.listCanvases().length, 1);

  // Its own checkout starts at the branch Bot names, and runs none of the repository's hooks.
  const author = ['-c', 'user.name=Bot Test', '-c', 'user.email=bot@example.com'];
  const commit = async (file: string) => {
    writeFileSync(join(shop, file), file);
    await git(shop, ['add', '.']);
    await git(shop, [...author, 'commit', '-qm', file]);
  };
  await git(shop, ['init', '-q', '-b', 'main']);
  await commit('prices.txt');
  await git(shop, ['checkout', '-q', '-b', 'dark']);
  await commit('dark.txt');
  await git(shop, ['checkout', '-q', 'main']);
  const hook = join(shop, '.git', 'hooks', 'post-checkout');
  writeFileSync(hook, '#!/bin/sh\ntouch ran\n', { mode: 0o755 });
  const own = await open({ folder: shop, worktree: { ...worktree, from: 'dark' } }, 'third');
  assert.ok(own.worktree);
  const { folder, branch, startsAt } = own.worktree;
  assert.deepEqual([branch, startsAt.split(' ')[0]], ['thread/darker', 'dark']);
  assert.equal(h.manager.sessionSummary(own.sessionId)?.cwd, folder);
  assert.deepEqual(readdirSync(folder).sort(), ['.git', 'dark.txt', 'prices.txt']);

  // One that does not open leaves neither its checkout nor its branch.
  t.mock.method(h.manager.chatLaunches, 'create', () => Promise.resolve(undefined));
  await assert.rejects(open({ folder: shop, worktree: { branch: 'late' } }, 'none'), /was closed/);
  assert.equal(await git(shop, ['branch', '--list', 'thread/late']), '');
});
