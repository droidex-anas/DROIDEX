import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import test from 'node:test';
import type { ServerEvent } from '@droidex/protocol';
import {
  frameHarness,
  turnScope,
  pauseAtSource,
  canvasCommandHandler,
  APP,
  PAGE,
  HEY,
  designSystem,
  harness,
  okReply,
  errorOf,
  createCanvas,
  createFrame,
} from '../testing/canvasBridgeSupport.js';
import {
  canvasRoot,
  observedFileSystem,
  quietBuilds,
  writeInput,
} from '../testing/canvasStorageSupport.js';
import { deferred } from '../testing/deferred.js';
import { CanvasScopes } from './canvasScopes.js';

test('a lost Create reply replays its durable canvas while the first commit is in flight', async (t) => {
  const reached = deferred();
  const release = deferred();
  let hold = true;
  const fs = observedFileSystem(async (operation, path) => {
    if (!hold || operation !== 'rename' || !path.endsWith('manifest.json')) return;
    hold = false;
    reached.resolve();
    await release.promise;
  });
  const canvas = await harness(t, { fs });
  const first = canvas.handle({
    type: 'canvas.createCanvas',
    requestId: 'first',
    appSessionId: APP,
    mutationId: 'same-create',
  });
  await reached.promise;
  const retry = canvas.handle({
    type: 'canvas.createCanvas',
    requestId: 'retry',
    appSessionId: APP,
    mutationId: 'same-create',
  });
  release.resolve();
  await Promise.all([first, retry]);

  const firstReply = okReply(canvas, 'first');
  const replay = okReply(canvas, 'retry');
  assert.deepEqual(replay, firstReply);
  assert.ok(firstReply.kind === 'canvasCreated');
  assert.deepEqual(
    canvas.workspace.listCanvases().map((item) => item.canvasId),
    [firstReply.canvasId],
  );
  assert.equal(canvas.workspace.attachedCanvasId(APP), firstReply.canvasId);
  // One canvas directory, beside the workspace's own writer-lease file.
  assert.deepEqual(
    (await readdir(canvas.root)).filter((name) => !name.startsWith('.')),
    [firstReply.canvasId],
  );
  assert.deepEqual((await readdir(canvas.root)).sort(), [
    '.writer-lease.sqlite',
    firstReply.canvasId,
  ]);
});

test('a replayed Create reports its canvas and the chat’s current attachment, creating and reattaching nothing', async (t) => {
  const canvas = await harness(t);
  await canvas.handle({
    type: 'canvas.createCanvas',
    requestId: 'first-create',
    appSessionId: APP,
    mutationId: 'detached-create',
  });
  const created = okReply(canvas, 'first-create');
  assert.ok('canvasId' in created && created.canvasId !== null);
  // A replay names the canvas it created and, apart from it, the one the chat is on now.
  const currentCanvasId = await createCanvas(canvas);
  await canvas.handle({
    type: 'canvas.createCanvas',
    requestId: 'replay-attached',
    appSessionId: APP,
    mutationId: 'detached-create',
  });
  assert.deepEqual(okReply(canvas, 'replay-attached'), {
    kind: 'canvasCreated',
    canvasId: created.canvasId,
    attachedCanvasId: currentCanvasId,
  });
  assert.equal(canvas.workspace.attachedCanvasId(APP), currentCanvasId);

  await canvas.handle({ type: 'canvas.detach', requestId: 'detach', appSessionId: APP });
  assert.deepEqual(okReply(canvas, 'detach'), { kind: 'attachment', canvasId: null });

  for (const requestId of ['retry-create', 'first-create']) {
    canvas.events.length = 0;
    await canvas.handle({
      type: 'canvas.createCanvas',
      requestId,
      appSessionId: APP,
      mutationId: 'detached-create',
    });
    const replay = okReply(canvas, requestId);
    assert.deepEqual(replay, {
      kind: 'canvasCreated',
      canvasId: created.canvasId,
      attachedCanvasId: null,
    });
  }
  assert.equal(canvas.workspace.attachedCanvasId(APP), null);
  assert.equal(canvas.workspace.listCanvases().length, 2);
});

test('attachment mutations refuse a chat the sidecar does not know', async (t) => {
  const canvas = await harness(t);
  const canvasId = await createCanvas(canvas);
  const commands = [
    {
      type: 'canvas.createCanvas',
      requestId: 'unknown-create',
      appSessionId: 'missing',
      mutationId: 'missing-create',
    },
    { type: 'canvas.attach', requestId: 'unknown-attach', appSessionId: 'missing', canvasId },
    { type: 'canvas.detach', requestId: 'unknown-detach', appSessionId: 'missing' },
  ];
  for (const command of commands) {
    await canvas.handle(command);
    assert.equal(errorOf(canvas, command.requestId).code, 'unknown_chat');
  }
  assert.equal(canvas.workspace.attachedCanvasId('missing'), null);
  assert.equal(canvas.workspace.listCanvases().length, 1);
});

test('an unreachable coordinate and an overlong request ID are refused at the bridge', async (t) => {
  const canvas = await harness(t);
  const canvasId = await createCanvas(canvas);

  // A coordinate no board could reach is refused here, before anything tries to
  // simplify the stroke that carries it.
  await canvas.handle({
    type: 'canvas.annotate',
    requestId: 'req-far',
    appSessionId: APP,
    canvasId,
    input: {
      mutationId: 'm-far',
      expectedAnnotationsVersion: 0,
      upserts: [
        {
          id: 'ann_far',
          kind: 'path',
          color: 'ink',
          points: [
            { x: 0, y: 0 },
            { x: 1e200, y: 0 },
          ],
        },
      ],
      deletes: [],
    },
  });
  const far = errorOf(canvas, 'req-far');
  assert.equal(far.code, 'invalid_input');
  assert.match(far.message, /board pixels/);

  // A correlation ID the renderer's validator would throw the reply away for is
  // refused here instead, so one bound holds on both sides of the wire.
  const tooLong = 'r'.repeat(129);
  await canvas.handle({ type: 'canvas.list', requestId: tooLong });
  assert.equal(errorOf(canvas, tooLong).code, 'invalid_input');
  await canvas.handle({ type: 'canvas.list', requestId: 'r'.repeat(128) });
  assert.equal(okReply(canvas, 'r'.repeat(128)).kind, 'summaries');
});

test('the bridge creates a seeded adjacent frame and refuses a seed outside its canvas lease', async (t) => {
  const canvas = await harness(t);
  const sourceCanvasId = await createCanvas(canvas);
  const designId = await createFrame(canvas, sourceCanvasId);
  await canvas.handle({
    type: 'canvas.write',
    requestId: 'req-seed-source',
    appSessionId: APP,
    canvasId: sourceCanvasId,
    input: writeInput('seed-source', designId, null, { 'main.tsx': HEY }),
  });
  const written = okReply(canvas, 'req-seed-source');
  assert.ok(written.kind === 'written');
  const input = {
    mutationId: 'seeded-variant',
    placeBeside: { designId },
    frames: [
      {
        name: 'Variant',
        width: 720,
        height: 720,
        designSystem,
        seed: {
          kind: 'revision',
          canvasId: sourceCanvasId,
          revision: { designId, revisionId: written.receipt.revisionId },
        },
      },
    ],
  };
  await canvas.handle({
    type: 'canvas.create',
    requestId: 'req-seeded',
    appSessionId: APP,
    canvasId: sourceCanvasId,
    input,
  });
  const created = okReply(canvas, 'req-seeded');
  assert.ok(created.kind === 'created');
  assert.deepEqual(created.created.frames[0]?.rect, { x: 0, y: 800, width: 720, height: 720 });
  const canvasId = (await canvas.workspace.createCanvas(APP, 'create-foreign-canvas')).canvasId;
  await canvas.handle({
    type: 'canvas.create',
    requestId: 'req-foreign-seed',
    appSessionId: APP,
    canvasId,
    input: { mutationId: 'foreign-seed', frames: input.frames },
  });
  assert.deepEqual(errorOf(canvas, 'req-foreign-seed'), {
    code: 'invalid_input',
    message: 'A seed revision must come from this canvas.',
  });
  assert.equal(canvas.workspace.snapshot(canvasId).frames.length, 0);
  assert.equal(canvas.workspace.snapshot(sourceCanvasId).frames.length, 2);
});

test('one request identity cannot carry two different requests', async (t) => {
  const canvas = await harness(t);
  await createCanvas(canvas);
  await canvas.handle({ type: 'canvas.attachment', requestId: 'req-same', appSessionId: APP });
  assert.deepEqual(okReply(canvas, 'req-same'), {
    kind: 'attachment',
    canvasId: canvas.workspace.attachedCanvasId(APP),
  });

  canvas.events.length = 0;
  await canvas.handle({ type: 'canvas.attachment', requestId: 'req-same', appSessionId: 'app-2' });
  const reused = errorOf(canvas, 'req-same');
  assert.equal(reused.code, 'invalid_input');
  assert.match(reused.message, /reused with different arguments/);

  // The same request repeated verbatim is answered from the original reply.
  canvas.events.length = 0;
  await canvas.handle({ type: 'canvas.attachment', requestId: 'req-same', appSessionId: APP });
  assert.equal(okReply(canvas, 'req-same').kind, 'attachment');
});

test('a chat that detaches while its write is staging does not commit it', async (t) => {
  const paused = pauseAtSource('main.tsx');
  const { canvas, canvasId, designId } = await frameHarness(t, { fs: paused.fs });

  const writing = canvas.handle({
    type: 'canvas.write',
    requestId: 'req-paused-write',
    appSessionId: APP,
    canvasId,
    input: writeInput('m-paused', designId, null, { 'main.tsx': HEY }),
  });
  await paused.reached;
  // The pane's authority is the attachment, and this chat has just given it up.
  await canvas.workspace.detach(APP);
  paused.release();
  await writing;

  assert.equal(errorOf(canvas, 'req-paused-write').code, 'scope_expired');
  assert.equal(canvas.workspace.snapshot(canvasId).frames[0]?.revisionId, null);
});

test('a request identity cannot revive a revoked turn lease', async (t) => {
  const stolen = 'turn-1';
  // Runs inside a commit, which is exactly when a stale turn's own write would
  // check its lease one last time.
  let insideCommit: (() => void) | null = null;
  const fs = observedFileSystem((operation, target) => {
    if (operation === 'rename' && target.endsWith('manifest.json')) insideCommit?.();
  });
  const { canvas, canvasId, designId } = await frameHarness(t, { fs });

  const agent = turnScope(canvasId, stolen);
  canvas.scopes.register(agent);
  canvas.scopes.revoke(agent.scopeId);
  let revivedMidRequest: boolean | null = null;
  insideCommit = () => {
    revivedMidRequest ??= canvas.scopes.isScopeActive(stolen);
  };

  // The renderer names the revoked lease as its own request ID.
  await canvas.handle({
    type: 'canvas.arrange',
    requestId: stolen,
    appSessionId: APP,
    canvasId,
    input: {
      mutationId: 'm-pane-arrange',
      frames: [
        { designId, expectedLayoutVersion: 0, rect: { x: 10, y: 10, width: 720, height: 720 } },
      ],
    },
  });
  insideCommit = null;
  assert.equal(okReply(canvas, stolen).kind, 'arranged');
  // `false`, not null: the sample has to have been taken inside the commit, or
  // the assertion proves nothing.
  assert.equal(revivedMidRequest, false);
  assert.equal(canvas.scopes.isScopeActive(stolen), false);
});

test('a workspace that failed to open answers every command the same way', async (t) => {
  const unhandled: unknown[] = [];
  const capture = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', capture);
  t.after(() => void process.off('unhandledRejection', capture));

  const root = await canvasRoot(t);
  const events: ServerEvent[] = [];
  const { handle } = canvasCommandHandler({
    ready: Promise.reject(new Error('canvases directory is read-only')),
    scopes: new CanvasScopes(),
    builds: quietBuilds(),
    events,
    root,
  });
  // Two event-loop turns: an unhandled rejection is reported after the
  // microtask queue drains, so a missing handler would already have fired.
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(unhandled, []);

  assert.equal(await handle({ type: 'canvas.list', requestId: 'req-list' }, PAGE), true);
  const [reply] = events;
  assert.ok(reply?.type === 'canvas.result' && !reply.ok);
  assert.equal(reply.error.code, 'storage_failed');
  assert.match(reply.error.message, /Canvas storage is unavailable/);
  assert.deepEqual(unhandled, []);
});

test('a change listener that throws loses its change, not the commit', async (t) => {
  const canvas = await harness(t);
  const canvasId = await createCanvas(canvas);
  await canvas.handle({ type: 'canvas.subscribe', requestId: 'req-subscribe', canvasId });
  const seen: number[] = [];
  canvas.workspace.changes.subscribe(() => {
    throw new Error('listener failed');
  });
  canvas.workspace.changes.subscribe((change) => seen.push(change.sequence));

  const designId = await createFrame(canvas, canvasId, 'req-create-after-throw');
  assert.ok(designId);
  assert.equal(seen.length, 1);
  assert.equal(canvas.events.filter((event) => event.type === 'canvas.change').length, 1);
});
