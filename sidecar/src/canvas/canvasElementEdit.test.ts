// `canvas.editElement` through the pane's dispatch boundary: what a layer move
// commits and how its retry answers. The frame is built by the real compiler,
// because an element map is what makes a target selectable at all.

import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import type { DesignCompiler } from './canvasCompilerProcesses.js';
import { CompilerWorker } from './compiler.js';
import { instrumentSource } from './sourceElements.js';
import { APP, editableElement, okReply } from '../testing/canvasBridgeSupport.js';

const sharedCompiler = new CompilerWorker();
const reuseCompiler = (): DesignCompiler => ({
  compile: (input, signal) => sharedCompiler.compile(input, signal),
  terminate: () => Promise.resolve(),
});
after(() => sharedCompiler.terminate());

test('a layer moves in one revision and answers the row it landed on; its retry answers without one', async (t) => {
  const main = 'export default function Hey(){return <main><h1>Hey</h1><p>Hi</p></main>}';
  const { canvas, canvasId, element } = await editableElement(
    t,
    { 'main.tsx': main },
    reuseCompiler,
  );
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
