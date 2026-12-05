import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { CanvasWorkspace } from './CanvasWorkspace.js';
import { CanvasScopes } from './canvasScopes.js';
import { CanvasStorageLoader } from './canvasStorage.js';
import { canvasRoot, quietBuilds } from '../testing/canvasStorageSupport.js';

test('persisted canvas storage opens with chat attachments before startup continues', async (t) => {
  const root = await canvasRoot(t);
  const seed = await CanvasWorkspace.open(root, quietBuilds(), {
    isChatKnown: () => true,
    isScopeActive: () => true,
    bindScopeCanvas: () => undefined,
  });
  const { canvasId } = await seed.createCanvas('chat-one', 'seed-canvas');
  await seed.close();

  const loader = new CanvasStorageLoader({
    directory: root,
    scopes: new CanvasScopes(),
    isChatKnown: () => true,
    isShuttingDown: () => false,
  });
  await loader.openPersisted();
  t.after(() => loader.workspace?.close());

  assert.equal(loader.workspace?.attachedCanvasId('chat-one'), canvasId);
});

test('missing canvas storage stays lazy and is not created at boot', async (t) => {
  const parent = await canvasRoot(t);
  const missing = join(parent, 'missing-canvas-storage');
  const loader = new CanvasStorageLoader({
    directory: missing,
    scopes: new CanvasScopes(),
    isChatKnown: () => true,
    isShuttingDown: () => false,
  });

  await loader.openPersisted();

  assert.equal(loader.workspace, undefined);
  assert.equal(existsSync(missing), false);
});

test('shutdown close releases a boot-opened writer lease without the canvas subsystem', async (t) => {
  const parent = await canvasRoot(t);
  const root = join(parent, 'boot-opened-canvas-storage');
  mkdirSync(root, { recursive: true });
  const deps = {
    isChatKnown: () => true,
    isScopeActive: () => true,
    bindScopeCanvas: () => undefined,
  };
  const loader = new CanvasStorageLoader({
    directory: root,
    scopes: new CanvasScopes(),
    isChatKnown: deps.isChatKnown,
    isShuttingDown: () => false,
  });
  await loader.openPersisted();

  await assert.rejects(CanvasWorkspace.open(root, quietBuilds(), deps), /already open/);
  await loader.closeOpen();

  const reopened = await CanvasWorkspace.open(root, quietBuilds(), deps);
  t.after(() => reopened.close());
  assert.equal(loader.workspace, undefined);
});
