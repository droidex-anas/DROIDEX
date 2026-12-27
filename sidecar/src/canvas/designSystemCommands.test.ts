import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startBridgeServer } from '../bridgeServer.js';
import { errorOf, harness, okReply, type Harness } from '../testing/canvasBridgeSupport.js';
import { pinScratchProfile } from '../testing/canvasStorageSupport.js';
import type { DesignSystemDocumentView, DesignSystemVersionRef } from '@droidex/protocol';
import { readDesignSystem, saveDesignSystem } from './designSystems.js';
import { SAMPLE_KIT } from '../testing/sampleKit.js';

pinScratchProfile();

async function readKit(
  canvas: Harness,
  ref: DesignSystemVersionRef,
): Promise<DesignSystemDocumentView> {
  const requestId = `read-${ref.id}-${String(canvas.events.length)}`;
  await canvas.handle({ type: 'canvas.readDesignSystem', requestId, ref });
  const reply = okReply(canvas, requestId);
  assert.ok(reply.kind === 'designSystem');
  return reply.system;
}

test('the document saves on its latest version, restores an older one and is announced', async (t) => {
  const canvas = await harness(t);
  await canvas.handle({
    type: 'canvas.copyDesignSystem',
    requestId: 'copy',
    mutationId: 'studio',
    source: { id: 'droidex', version: 1 },
    name: 'Studio',
  });
  const first = await readKit(canvas, { id: 'studio', version: 1 });
  const save = {
    type: 'canvas.saveDesignSystem',
    id: 'studio',
    cover: null,
    sections: first.sections,
  };
  await canvas.handle({
    ...save,
    requestId: 'save',
    mutationId: 'save-2',
    baseVersion: 1,
    name: 'Studio two',
  });
  assert.deepEqual(okReply(canvas, 'save'), {
    kind: 'designSystemSaved',
    ref: { id: 'studio', version: 2 },
    diagnostics: [],
  });
  const second = await readKit(canvas, { id: 'studio', version: 2 });
  assert.deepEqual([second.name, second.cover, second.latestVersion], ['Studio two', null, 2]);
  assert.deepEqual(second.savedBy, { actor: 'user' });
  // The document edits only what it shows, so the source stays the base's.
  assert.deepEqual(await readDesignSystem({ id: 'studio', version: 2 }), {
    ...(await readDesignSystem({ id: 'studio', version: 1 })),
    version: 2,
    name: 'Studio two',
    cover: null,
  });

  await canvas.handle({
    ...save,
    requestId: 'stale',
    mutationId: 'stale',
    baseVersion: 1,
    name: 'Late',
  });
  assert.deepEqual(errorOf(canvas, 'stale'), {
    code: 'revision_conflict',
    message: 'This design system now has version 2. Read it again and save on top of it.',
    latestVersion: 2,
  });

  await canvas.handle({
    type: 'canvas.restoreDesignSystemVersion',
    requestId: 'restore',
    mutationId: 'restore-1',
    id: 'studio',
    version: 1,
    onto: 2,
  });
  const restored = await readKit(canvas, { id: 'studio', version: 3 });
  assert.equal(restored.name, 'Studio');
  await canvas.handle({
    type: 'canvas.listDesignSystemVersions',
    requestId: 'history',
    id: 'studio',
  });
  const history = okReply(canvas, 'history');
  assert.ok(history.kind === 'designSystemVersions');
  assert.deepEqual(
    history.versions.map((entry) => entry.version),
    [3, 2, 1],
  );

  const deleteStudio = {
    type: 'canvas.setDesignSystemDeleted',
    requestId: 'delete',
    mutationId: 'delete-studio',
    id: 'studio',
    deleted: true,
  };
  await canvas.handle(deleteStudio);
  assert.deepEqual(okReply(canvas, 'delete'), { kind: 'ok' });
  // Every write is announced so other windows refetch; the stale save is not.
  assert.equal(
    canvas.events.filter((event) => event.type === 'canvas.designSystemsChanged').length,
    4,
  );

  // design_system_save saves through the same owner, so an agent's save is announced too.
  await canvas.handle({ ...deleteStudio, requestId: 'undo', mutationId: 'undo', deleted: false });
  const before = canvas.events.length;
  await saveDesignSystem(await readDesignSystem({ id: 'studio', version: 3 }), {
    mutationId: 'agent-save',
    baseVersion: 3,
    savedBy: { actor: 'agent', appSessionId: 'chat-one' },
  });
  assert.deepEqual(canvas.events.slice(before), [
    { type: 'canvas.designSystemsChanged', id: 'studio' },
  ]);
});

const SAMPLE_REF = { id: SAMPLE_KIT.id, version: SAMPLE_KIT.version };

function saveSample() {
  return saveDesignSystem(SAMPLE_KIT, {
    mutationId: 'sample',
    baseVersion: null,
    savedBy: { actor: 'user' },
  });
}

test('only Electron main’s token reaches the export route', async (t) => {
  const destination = await mkdtemp(join(tmpdir(), 'kit-export-'));
  t.after(() => rm(destination, { recursive: true, force: true }));
  const bridge = startBridgeServer({
    requestedPort: 0,
    token: 'renderer-token',
    canvasExportToken: 'host-token',
    onCommand: async () => undefined,
  });
  t.after(() => bridge.close());
  await bridge.ready;
  const post = (token: string, body: unknown) =>
    fetch(`http://127.0.0.1:${String(bridge.port)}/canvas/design-system-export`, {
      method: 'POST',
      headers: { 'x-canvas-export-token': token },
      body: JSON.stringify(body),
    });
  await saveSample();
  const request = { ref: SAMPLE_REF, destinationDirectory: destination };

  assert.equal((await post('renderer-token', request)).status, 404);
  assert.deepEqual(await readdir(destination), []);
  const exported = await post('host-token', request);
  assert.equal(exported.status, 200);
  assert.deepEqual(await exported.json(), { filesWritten: 23 });
});
