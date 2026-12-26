import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { prepareSessionFirstTurn } from '../canvas/canvasSessionCreate.js';
import { CanvasWorkspace } from '../canvas/CanvasWorkspace.js';
import { canonicalPath } from '../filesystemPaths.js';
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
  h.runtime.createQueue.length = 0;
  const again = await open(
    { title: 'Pricing, darker', canvas: { name: 'pricing page' }, folder: shop },
    'second',
  );
  assert.equal(h.manager.sessionSummary(again.sessionId)?.cwd, shop);
  assert.equal(workspace.attachedCanvasId(again.sessionId), canvasId);
  assert.equal(workspace.listCanvases().length, 1);
});
