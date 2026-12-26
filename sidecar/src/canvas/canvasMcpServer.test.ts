import assert from 'node:assert/strict';
import test from 'node:test';
import { harness, openTurn } from '../testing/canvasMcpSupport.js';
import { pinScratchProfile } from '../testing/canvasStorageSupport.js';
import { deferred } from '../testing/deferred.js';

pinScratchProfile();

const droidexKit = { id: 'droidex', version: 1, mode: 'dark' } as const;
const frame = { name: 'Hey', width: 720, height: 520, designSystem: droidexKit };

test('HTTP Canvas calls strictly validate raw arguments and return payload-free refusal envelopes', async (t) => {
  const { scopeId, ...h } = await openTurn(t);
  const config = await h.server.start();
  t.after(() => h.server.close());
  assert.ok('url' in config);
  for (const [name, args, code] of [
    ['canvas_read', { unexpected: 'HTTP_SENTINEL' }, 'invalid_input'],
    [
      'canvas_write',
      {
        scopeId,
        mutationId: 'invalid-path',
        designId: 'one',
        expectedRevisionId: null,
        files: { '../HTTP_SENTINEL.tsx': 'HTTP_SENTINEL' },
        deletedPaths: [],
      },
      'invalid_source_path',
    ],
  ] as const) {
    await t.test(code, async () => {
      const response = await fetch(config.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      });
      const text = await response.text();
      assert.ok(!text.includes('HTTP_SENTINEL'));
      const data =
        text
          .split('\n')
          .find((line) => line.startsWith('data: '))
          ?.slice(6) ?? text;
      const result = JSON.parse(data).result;
      assert.ok(result);
      assert.equal(result.isError, true);
      assert.equal(JSON.parse(result.content[0].text).code, code);
    });
  }
  assert.deepEqual(h.workspace.listCanvases(), []);
});

test('read binds the newest steer, an earlier named lease stays pinned, and another chat cannot borrow it', async (t) => {
  const h = await harness(t);
  const first = h.turns.beginTurn('chat-one', {
    designs: [{ designId: 'first', revisionId: null }],
    elements: [],
    designSystem: droidexKit,
  });
  const oldId = h.turns.activeScope('chat-one')?.scopeId;
  first.addSteer({
    designs: [{ designId: 'steered', revisionId: null }],
    elements: [],
    designSystem: droidexKit,
  });
  // A call naming no lease cannot act under the steer's until the model reads it.
  const unread = await h.call('canvas_create', { mutationId: 'steered', frames: [frame] });
  assert.equal(unread.code, 'scope_expired');
  assert.deepEqual(
    (await h.call('canvas_read', {})).pinned?.designs.map((ref) => ref.designId),
    ['steered'],
  );
  assert.deepEqual(
    (await h.call('canvas_read', { scopeId: oldId })).pinned?.designs.map((ref) => ref.designId),
    ['first'],
  );

  const other = h.turns.beginTurn('child-chat', undefined);
  const childId = h.turns.activeScope('child-chat')?.scopeId;
  assert.equal((await h.call('canvas_read', { scopeId: childId })).code, 'invalid_input');
  other.revoke();
  assert.equal((await h.call('canvas_read', { scopeId: childId })).code, 'invalid_input');
  first.revoke();
  const expired = await h.call('canvas_read', { scopeId: oldId });
  assert.equal(expired.code, 'scope_expired');
  assert.equal(expired.message, 'That request belongs to a turn that already ended.');
});

for (const [ending, refusalCode] of [
  ['settlement', 'scope_expired'],
  ['provider replacement', 'invalid_input'],
] as const)
  test(`a delayed mutation cannot borrow the next turn's authority after ${ending}`, async (t) => {
    const h = await harness(t);
    const first = h.turns.beginTurn('chat-one', undefined);
    assert.equal((await h.call('canvas_read', {})).ok, true);
    const oldScopeId = h.turns.activeScope('chat-one')?.scopeId;
    assert.ok(oldScopeId);
    const delivery = deferred();
    const input = { mutationId: 'delayed-create', frames: [frame] };
    // An HTTP harness delivers the call it made in the first turn only now.
    const pending = delivery.promise.then(() => h.call('canvas_create', input));
    if (ending === 'settlement') first.revoke();
    else h.turns.endSession('chat-one');
    // Between turns no lease is live, so a call naming none has no authority.
    assert.equal((await h.call('canvas_create', input)).code, 'scope_expired');
    h.turns.beginTurn('chat-one', undefined);
    delivery.resolve();
    const delayed = await pending;
    assert.equal(delayed.code, 'scope_expired');
    assert.equal(delayed.next, 'Call canvas_read, then call again.');
    assert.equal(
      (await h.call('canvas_create', { ...input, scopeId: oldScopeId })).code,
      refusalCode,
    );
    assert.deepEqual(h.workspace.listCanvases(), []);
    assert.equal(h.workspace.attachedCanvasId('chat-one'), null);

    // Once the new turn reads the canvas, a call naming no lease acts in it.
    assert.equal((await h.call('canvas_read', {})).ok, true);
    const current = await h.call('canvas_create', input);
    assert.equal(current.ok, true);
    assert.equal(h.workspace.attachedCanvasId('chat-one'), current.created?.canvasId);
  });

test('a frame-scoped turn cannot read or view another frame on the same canvas', async (t) => {
  const h = await harness(t);
  const wholeCanvas = h.turns.beginTurn('chat-one', undefined);
  await h.call('canvas_read', {});
  const created = await h.call('canvas_create', {
    mutationId: 'create-pair',
    frames: [frame, { ...frame, name: 'Other' }],
  });
  assert.ok(created.created);
  const [allowed, other] = created.created.frames;
  wholeCanvas.revoke();
  const scoped = h.turns.beginTurn('chat-one', {
    designs: [{ designId: allowed.designId, revisionId: null }],
    elements: [],
    designSystem: droidexKit,
  });
  const summary = await h.call('canvas_read', {});
  assert.equal(summary.ok, true);
  assert.deepEqual(
    summary.frames?.map((item) => item.designId),
    [allowed.designId],
  );
  const source = await h.call('canvas_source', { designId: other.designId });
  assert.equal(source.code, 'scope_expired');
  assert.match(source.next ?? '', /only the frames the user pinned/);
  assert.equal(
    (await h.call('canvas_view', { designIds: [other.designId] })).code,
    'scope_expired',
  );
  scoped.revoke();
});
