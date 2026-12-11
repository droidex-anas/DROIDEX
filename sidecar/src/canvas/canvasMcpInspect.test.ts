import assert from 'node:assert/strict';
import test from 'node:test';
import { canvasError } from './canvasError.js';
import { harness, toolContent } from '../testing/canvasMcpSupport.js';
import { CANVAS_PNG, pinScratchProfile } from '../testing/canvasStorageSupport.js';

pinScratchProfile();

const droidexKit = { id: 'droidex', version: 1, mode: 'dark' } as const;
const frame = { name: 'Hey', width: 720, height: 520, designSystem: droidexKit };

test('canvas_inspect shows frames to compare beside the first, and names any it cannot see', async (t) => {
  const png = CANVAS_PNG.toString('base64');
  let blocked = '';
  const h = await harness(t, undefined, (_canvasId, ref) => {
    if (ref.designId === blocked)
      return Promise.reject(canvasError('capture_unavailable', 'Not on show.'));
    return Promise.resolve(png);
  });
  h.turns.beginTurn('chat-one', undefined);
  const scopeId = (await h.call('canvas_read', {})).scopeId;
  const created = await h.call('canvas_create', {
    scopeId,
    mutationId: 'create',
    frames: [frame, { ...frame, name: 'Two' }, { ...frame, name: 'Three' }],
  });
  assert.ok(created.created);
  const [first, second, third] = created.created.frames.map((entry) => entry.designId);
  for (const designId of [first, second, third]) {
    const written = await h.call('canvas_write', {
      scopeId,
      mutationId: `write-${designId}`,
      designId,
      expectedRevisionId: null,
      files: { 'main.tsx': 'export default () => <p>Hey</p>' },
      deletedPaths: [],
    });
    assert.ok(written.receipt);
  }
  blocked = third;
  const inspect = h.server.tools.find((entry) => entry.name === 'canvas_inspect');
  assert.ok(inspect);

  const content = toolContent(
    await inspect.handler({ designId: first, kind: 'screenshot', compareWith: [second, third] }),
  );
  assert.equal(content.length, 3);
  const reply = JSON.parse(content[0].text ?? '') as {
    image: number;
    compared: { designId: string; image?: number; unavailable?: string }[];
  };
  assert.equal(reply.image, 1);
  assert.deepEqual(
    reply.compared.map(({ designId, image, unavailable }) => ({ designId, image, unavailable })),
    [
      { designId: second, image: 2, unavailable: undefined },
      { designId: third, image: undefined, unavailable: 'Not on show.' },
    ],
  );

  const refused = await h.call('canvas_inspect', { designId: first, compareWith: [second] });
  assert.equal(refused.code, 'invalid_input');
  const repeated = await h.call('canvas_inspect', {
    designId: first,
    kind: 'screenshot',
    compareWith: [second, first],
  });
  assert.equal(repeated.code, 'invalid_input');

  // A frame that is not on the canvas is reported, and the rest still show.
  const missing = toolContent(
    await inspect.handler({ designId: first, kind: 'screenshot', compareWith: ['dsg_gone'] }),
  );
  assert.equal(missing.length, 2);
  const gone = JSON.parse(missing[0].text ?? '') as { compared: { unavailable?: string }[] };
  assert.match(gone.compared[0].unavailable ?? '', /not on this canvas/);
});
