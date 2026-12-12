// canvas_edit, canvas_remove and canvas_arrange's align and distribute, and the
// refusal envelope every canvas tool answers with. Calls name no scopeId, as
// agents do: each acts in the chat's current turn.

import assert from 'node:assert/strict';
import test from 'node:test';
import { harness, openTurn, type Harness } from '../testing/canvasMcpSupport.js';
import { pinScratchProfile } from '../testing/canvasStorageSupport.js';
import { instrumentSource } from './sourceElements.js';

pinScratchProfile();

const droidexKit = { id: 'droidex', version: 1, mode: 'dark' } as const;
const frame = { name: 'Hey', width: 720, height: 520, designSystem: droidexKit };
const REWRITE = 'Read its file with canvas_source and change it with canvas_write.';

/** Frames made in a turn that has since ended, the first written with `source`. */
async function writtenFrames(h: Harness, source: string, count = 1) {
  const turn = h.turns.beginTurn('chat-one', undefined);
  await h.call('canvas_read', {});
  const created = await h.call('canvas_create', {
    mutationId: 'create',
    frames: Array.from({ length: count }, (_, index) => ({ ...frame, name: `Hey ${index}` })),
  });
  assert.ok(created.created);
  const { canvasId, frames } = created.created;
  const designId = frames[0].designId;
  const written = await h.call('canvas_write', {
    mutationId: 'write',
    designId,
    expectedRevisionId: null,
    files: { 'main.tsx': source },
  });
  assert.equal(written.build?.status, 'ready');
  assert.ok(written.receipt);
  turn.revoke();
  return { canvasId, designId, revisionId: written.receipt.revisionId, frames };
}

/** A new turn, opened with canvas_read, in which the user picked the revision's first element. */
async function pickFirstElement(
  h: Harness,
  canvasId: string,
  designId: string,
  revisionId: string,
) {
  const files = await h.workspace.readFiles(canvasId, { designId, revisionId });
  const [first] = instrumentSource({ ...files }, revisionId).elements;
  const element = { designId, revisionId, elementId: first.elementId, instancePath: '0' };
  const turn = h.turns.beginTurn('chat-one', {
    designs: [{ designId, revisionId }],
    elements: [element],
    designSystem: droidexKit,
  });
  await h.call('canvas_read', {});
  return { turn, elementId: first.elementId };
}

async function mainOf(h: Harness, canvasId: string, designId: string, revisionId: string) {
  return (await h.workspace.readFiles(canvasId, { designId, revisionId }))['main.tsx'] ?? '';
}

test('canvas_edit changes a picked element’s text or styles, and answers a retry from its receipt', async (t) => {
  const h = await harness(t);
  const source = 'export default function Hey() {\n  return <h1>Hey</h1>;\n}';
  const { canvasId, designId, revisionId } = await writtenFrames(h, source);
  const first = await pickFirstElement(h, canvasId, designId, revisionId);
  const edit = { mutationId: 'retitle', designId, elementId: first.elementId, text: 'Welcome' };

  const both = await h.call('canvas_edit', {
    ...edit,
    styles: [{ property: 'color', value: 'red' }],
  });
  assert.equal(both.code, 'invalid_input');
  assert.match(both.message ?? '', /one per edit/);
  const unpicked = await h.call('canvas_edit', { ...edit, elementId: 'el_unpicked' });
  assert.deepEqual([unpicked.code, unpicked.next], ['invalid_input', REWRITE]);

  const retitled = await h.call('canvas_edit', edit);
  assert.equal(retitled.build?.status, 'ready');
  assert.ok(retitled.receipt);
  assert.notEqual(retitled.receipt.revisionId, revisionId);
  assert.match(await mainOf(h, canvasId, designId, retitled.receipt.revisionId), /<h1>Welcome/);
  assert.deepEqual((await h.call('canvas_edit', edit)).receipt, retitled.receipt);
  // The pick names the revision the user saw, so once the frame changes, edits go through the file.
  const again = await h.call('canvas_edit', { ...edit, mutationId: 'again', text: 'Hello' });
  assert.deepEqual([again.code, again.next], ['stale_revision', REWRITE]);
  first.turn.revoke();

  const second = await pickFirstElement(h, canvasId, designId, retitled.receipt.revisionId);
  const restyled = await h.call('canvas_edit', {
    mutationId: 'restyle',
    designId,
    elementId: second.elementId,
    styles: [{ property: 'color', value: '--ds-accent' }],
  });
  assert.ok(restyled.receipt);
  const main = await mainOf(h, canvasId, designId, restyled.receipt.revisionId);
  assert.match(main, /text-accent|--ds-accent/);
  assert.match(main, /Welcome/);
});

test('canvas_remove removes frames once, and a pinned turn removes only its own', async (t) => {
  const h = await harness(t);
  const { canvasId, frames } = await writtenFrames(h, 'export default () => <p>Hey</p>', 3);
  const [gone, pinned, other] = frames.map((entry) => entry.designId);
  const turn = h.turns.beginTurn('chat-one', undefined);
  await h.call('canvas_read', {});
  const remove = { mutationId: 'remove', designIds: [gone] };

  assert.deepEqual((await h.call('canvas_remove', remove)).removedDesignIds, [gone]);
  assert.equal((await h.call('canvas_remove', remove)).ok, true, 'a retry answers the same');
  const left = () => h.workspace.snapshot(canvasId).frames.map((entry) => entry.designId);
  assert.deepEqual(left(), [pinned, other]);
  turn.revoke();

  h.turns.beginTurn('chat-one', {
    designs: [{ designId: pinned, revisionId: null }],
    elements: [],
    designSystem: droidexKit,
  });
  await h.call('canvas_read', {});
  const refused = await h.call('canvas_remove', { mutationId: 'other', designIds: [other] });
  assert.equal(refused.code, 'scope_expired');
  assert.match(refused.next ?? '', /only the frames the user pinned/);
  assert.deepEqual(left(), [pinned, other]);
});

test('canvas_arrange aligns and distributes frames from where they stand', async (t) => {
  const h = await harness(t);
  const { canvasId } = await writtenFrames(h, 'export default () => <p>Hey</p>', 3);
  h.turns.beginTurn('chat-one', undefined);
  await h.call('canvas_read', {});
  const placed = () => h.workspace.snapshot(canvasId).frames;
  const listed = () =>
    placed().map(({ designId, layoutVersion }) => ({
      designId,
      expectedLayoutVersion: layoutVersion,
    }));
  // Stagger them first, so aligning has something to do.
  const staggered = await h.call('canvas_arrange', {
    mutationId: 'stagger',
    frames: listed().map((entry, index) => ({
      ...entry,
      rect: { x: index * 1000, y: index * 90, width: 720, height: 520 },
    })),
  });
  assert.equal(staggered.ok, true);

  const align = { mutationId: 'align', frames: listed(), align: 'top' };
  const aligned = await h.call('canvas_arrange', align);
  assert.equal(aligned.ok, true);
  assert.deepEqual(
    placed().map(({ rect }) => rect.y),
    [0, 0, 0],
  );
  // A retry of the same ask, its reply lost and a frame moved since, gets the same receipt.
  await h.call('canvas_arrange', {
    mutationId: 'nudge',
    frames: [{ ...listed()[0], rect: { x: 0, y: -40, width: 720, height: 520 } }],
  });
  const retried = await h.call('canvas_arrange', align);
  assert.equal(retried.ok, true);
  assert.equal(retried.change?.sequence, aligned.change?.sequence);
  await h.call('canvas_arrange', {
    mutationId: 'unnudge',
    frames: [{ ...listed()[0], rect: { x: 0, y: 0, width: 720, height: 520 } }],
  });
  await h.call('canvas_arrange', {
    mutationId: 'spread',
    frames: listed().map((entry, index) =>
      index === 1 ? { ...entry, rect: { x: 760, y: 0, width: 720, height: 520 } } : entry,
    ),
  });
  const spread = await h.call('canvas_arrange', {
    mutationId: 'distribute',
    frames: listed(),
    distribute: 'horizontal',
  });
  assert.equal(spread.ok, true);
  assert.deepEqual(
    placed().map(({ rect }) => rect.x),
    [0, 1000, 2000],
  );

  const mixed = await h.call('canvas_arrange', {
    mutationId: 'mixed',
    frames: [{ ...listed()[0], rect: { x: 0, y: 0, width: 720, height: 520 } }],
    align: 'left',
  });
  assert.match(mixed.message ?? '', /Leave rects out/);
  const lone = await h.call('canvas_arrange', {
    mutationId: 'lone',
    frames: listed().slice(0, 1),
    align: 'left',
  });
  assert.match(lone.message ?? '', /two or more/);
});

test('every refusal answers ok, code, message and the next step, and nothing more', async (t) => {
  const h = await openTurn(t);
  const missing = await h.call('canvas_source', { designId: 'dsg_gone' });
  assert.deepEqual(missing, {
    ok: false,
    code: 'invalid_input',
    message: 'That frame is not on this canvas.',
    next: 'Read the board with canvas_read and use a designId it lists.',
  });
  const malformed = await h.call('canvas_view', { designIds: [] });
  assert.deepEqual(Object.keys(malformed), ['ok', 'code', 'message', 'next']);
  assert.equal(malformed.next, 'Correct the arguments the message names and call again.');
});
