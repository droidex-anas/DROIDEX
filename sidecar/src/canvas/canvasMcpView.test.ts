import assert from 'node:assert/strict';
import test from 'node:test';
import { canvasError } from './canvasError.js';
import { harness, toolContent } from '../testing/canvasMcpSupport.js';
import { CANVAS_PNG, pinScratchProfile } from '../testing/canvasStorageSupport.js';

pinScratchProfile();

const droidexKit = { id: 'droidex', version: 1, mode: 'dark' } as const;
const frame = { name: 'Hey', width: 720, height: 520, designSystem: droidexKit };

test('canvas_view shows each frame beside its build, and names any it cannot see', async (t) => {
  const png = CANVAS_PNG.toString('base64');
  let blocked = '';
  const h = await harness(t, undefined, (_canvasId, ref) => {
    if (ref.designId === blocked)
      return Promise.reject(canvasError('capture_unavailable', 'Not on show.'));
    return Promise.resolve(png);
  });
  h.turns.beginTurn('chat-one', undefined);
  await h.call('canvas_read', {});
  const created = await h.call('canvas_create', {
    mutationId: 'create',
    frames: [frame, { ...frame, name: 'Two' }, { ...frame, name: 'Three' }],
  });
  assert.ok(created.created);
  const [first, second, third] = created.created.frames.map((entry) => entry.designId);
  for (const designId of [first, second, third]) {
    const written = await h.call('canvas_write', {
      mutationId: `write-${designId}`,
      designId,
      expectedRevisionId: null,
      files: { 'main.tsx': 'export default () => <p>Hey</p>' },
    });
    assert.ok(written.receipt);
  }
  blocked = third;
  const view = h.server.tools.find((entry) => entry.name === 'canvas_view');
  assert.ok(view);

  const content = toolContent(await view.handler({ designIds: [first, second, third] }));
  assert.equal(content.length, 3);
  const reply = JSON.parse(content[0].text ?? '') as {
    frames: { designId: string; image?: number; unavailable?: string; build?: unknown }[];
  };
  assert.deepEqual(
    reply.frames.map(({ designId, image, unavailable }) => ({ designId, image, unavailable })),
    [
      { designId: first, image: 1, unavailable: undefined },
      { designId: second, image: 2, unavailable: undefined },
      { designId: third, image: undefined, unavailable: 'Not on show.' },
    ],
  );
  assert.ok(reply.frames[0].build, 'each frame seen carries its build report');

  const repeated = await h.call('canvas_view', { designIds: [first, first] });
  assert.equal(repeated.code, 'invalid_input');

  // A frame that is not on the canvas is reported, and the rest still show.
  const missing = toolContent(await view.handler({ designIds: [first, 'dsg_gone'] }));
  assert.equal(missing.length, 2);
  const gone = JSON.parse(missing[0].text ?? '') as { frames: { unavailable?: string }[] };
  assert.match(gone.frames[1].unavailable ?? '', /not on this canvas/);

  // When nothing can be seen, the call fails with the reason and the step to take.
  const unseen = await h.call('canvas_view', { designIds: [third] });
  assert.equal(unseen.code, 'capture_unavailable');
  assert.match(unseen.next ?? '', /build report/);
});
