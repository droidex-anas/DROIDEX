// `canvas.editElement` through the pane's dispatch boundary: what a direct edit
// commits, which targets it refuses, and how a retry answers from the original
// receipt. The frame is built by the real compiler, because an element map is
// what makes a target selectable at all.

import assert from 'node:assert/strict';
import test from 'node:test';
import { instrumentSource } from './sourceElements.js';
import {
  APP,
  canvasCommandHandler,
  EDITABLE,
  editableElement,
  errorOf,
  okReply,
  PAGE,
} from '../testing/canvasBridgeSupport.js';

test('a direct element edit commits a new revision and rejects untrusted targets', async (t) => {
  const { canvas, canvasId, element } = await editableElement(t);
  const edit = async (requestId: string, change: object, selected = element) => {
    await canvas.handle({
      type: 'canvas.editElement',
      requestId,
      appSessionId: APP,
      canvasId,
      input: { mutationId: requestId, edit: { element: selected, change } },
    });
  };

  await edit('req-bad-token', {
    kind: 'style',
    styles: [{ property: 'color', value: '--not-a-kit-token' }],
  });
  assert.equal(errorOf(canvas, 'req-bad-token').code, 'invalid_edit');
  await edit('req-token-kind', { kind: 'token', property: 'color', token: '--ds-accent' });
  assert.equal(errorOf(canvas, 'req-token-kind').code, 'invalid_input');
  await edit('req-repeated', {
    kind: 'style',
    styles: [
      { property: 'color', value: '--ds-accent' },
      { property: 'color', value: '--ds-fg' },
    ],
  });
  assert.equal(errorOf(canvas, 'req-repeated').code, 'invalid_input');
  await edit('req-image', { kind: 'image', assetId: 'not_owned' });
  assert.equal(errorOf(canvas, 'req-image').code, 'unsupported_edit');
  await edit(
    'req-unknown',
    { kind: 'text', value: 'Changed' },
    { ...element, elementId: 'unknown' },
  );
  assert.equal(errorOf(canvas, 'req-unknown').code, 'stale_reference');
  await edit(
    'req-malformed',
    { kind: 'text', value: 'Changed' },
    { ...element, elementId: '../bad' },
  );
  assert.equal(errorOf(canvas, 'req-malformed').code, 'invalid_input');
  assert.equal((await canvas.workspace.readFiles(canvasId, element))['main.tsx'], EDITABLE);

  await edit('req-edit-valid', {
    kind: 'style',
    styles: [
      { property: 'color', value: '--ds-accent' },
      { property: 'padding', value: '16px' },
      { property: 'flexDirection', value: 'column' },
      { property: 'width', value: '321px' },
    ],
  });
  const changed = okReply(canvas, 'req-edit-valid');
  assert.ok(changed.kind === 'edited');
  assert.notEqual(changed.receipt.revisionId, element.revisionId);
  const edited = (await canvas.workspace.readFiles(canvasId, changed.receipt))['main.tsx'] ?? '';
  for (const written of ['var(--ds-accent)', 'flex-col', 'width: 321'])
    assert.ok(edited.includes(written), `${written} in ${edited}`);
  assert.match(edited, /p-\[var\(--ds-space-4\)\]|p-4/);
  await edit('req-old-revision', { kind: 'text', value: 'Again' });
  assert.equal(errorOf(canvas, 'req-old-revision').code, 'stale_revision');
});

test('a retried element edit returns its original receipt through a new handler', async (t) => {
  const { canvas, canvasId, element } = await editableElement(t);

  const command = {
    type: 'canvas.editElement',
    requestId: 'req-edit-first',
    appSessionId: APP,
    canvasId,
    input: {
      mutationId: 'm-edit-retry',
      edit: { element, change: { kind: 'text', value: 'Welcome' } },
    },
  };
  await canvas.handle(command);
  const first = okReply(canvas, 'req-edit-first');
  assert.ok(first.kind === 'edited');

  const { handle: replay } = canvasCommandHandler({
    ready: Promise.resolve(canvas.workspace),
    scopes: canvas.scopes,
    builds: canvas.builds,
    events: canvas.events,
    root: canvas.root,
  });
  await replay({ ...command, requestId: 'req-edit-retry' }, PAGE);
  const retried = okReply(canvas, 'req-edit-retry');
  assert.deepEqual(retried, first);
  await replay(
    {
      ...command,
      requestId: 'req-edit-reused',
      input: {
        ...command.input,
        edit: { ...command.input.edit, change: { kind: 'text', value: 'Other' } },
      },
    },
    PAGE,
  );
  assert.equal(errorOf(canvas, 'req-edit-reused').code, 'invalid_input');
  assert.equal(canvas.workspace.snapshot(canvasId).sequence, first.receipt.sequence);
});

test('a layer moves in one revision and answers the row it landed on; its retry answers without one', async (t) => {
  const main = 'export default function Hey(){return <main><h1>Hey</h1><p>Hi</p></main>}';
  const { canvas, canvasId, element } = await editableElement(t, { 'main.tsx': main });
  const build = canvas.builds.stateOf(canvasId, element.designId);
  assert.ok(build.status === 'ready');
  const row = (name: string) => build.outline.nodes.find((node) => node.name === name)?.nodeId;
  const { designId, revisionId } = element;
  const command = {
    type: 'canvas.editElement',
    requestId: 'req-move',
    appSessionId: APP,
    canvasId,
    input: {
      mutationId: 'm-move',
      edit: {
        layer: { designId, revisionId, nodeId: row('p') },
        change: { kind: 'move', parentId: row('main'), beforeId: row('h1') },
      },
    },
  };
  await canvas.handle(command);
  const moved = okReply(canvas, 'req-move');
  assert.ok(moved.kind === 'edited');
  const files = await canvas.workspace.readFiles(canvasId, moved.receipt);
  assert.equal(
    files['main.tsx'],
    'export default function Hey(){return <main><p>Hi</p><h1>Hey</h1></main>}',
  );
  const landed = instrumentSource({ ...files }, moved.receipt.revisionId).outline.nodes.find(
    (node) => node.nodeId === moved.landed,
  );
  assert.equal(landed?.text, 'Hi');

  await canvas.handle({ ...command, requestId: 'req-move-retry' });
  assert.deepEqual(okReply(canvas, 'req-move-retry'), { ...moved, landed: null });
});
