import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { isCanvasEvent } from '@droidex/protocol/wire';
import {
  board,
  buildHost,
  COMPILE_FAILED,
  controlledBuildHost,
  fakeDeadlines,
  holdBuildOutput,
  holdOutcomeWrite,
  refuseOutcomeReads,
} from '../testing/canvasBuildSupport.js';
import { CanvasBuilds } from './CanvasBuilds.js';
import { terminateAtManifestRename } from '../testing/canvasStorageSupport.js';
import { CanvasFiles } from './canvasFiles.js';
import {
  twoDesigns,
  rebuildAfterCacheMiss,
  buildingDesign,
  diagnosticFailure,
  diagnosticCodes,
  drained,
  readyElementMap,
  readyState,
  recoverArtifact,
  reportedStates,
  savedManifest,
} from '../testing/canvasBuildFixtures.js';
import { CompilerWorker } from './compiler.js';
import { mockCompilerThreads } from '../testing/canvasCompilerSupport.js';
import { holdBuildManifest } from '../testing/canvasStorageSupport.js';

test('an older build that finishes under a newer one publishes nothing', async (t) => {
  const storage = holdBuildOutput();
  const canvas = await board(t, { fs: storage.fs });
  const [designId] = await canvas.create('Hey');
  assert.ok(designId);
  const first = await canvas.write(designId, null, 'one');
  const older = await canvas.fleet.compile(1);
  // The older build compiles and is saving its artifact when the next write
  // arrives, so its publication has to lose the frame it captured.
  storage.arm();
  older.ready('artifact-older');
  await storage.reached;
  const second = await canvas.write(designId, first.revisionId, 'two');
  const newer = await canvas.fleet.compile(2);
  assert.equal(older.signal.aborted, true);
  assert.equal(canvas.deadlines.live(), 1, 'the superseded build released its slot');

  storage.release();
  newer.ready('artifact-newer');
  await canvas.reported(designId, 'ready');

  const ready = readyState(second.revisionId, 'artifact-newer', 2);
  assert.deepEqual(canvas.frame(designId).build, ready);
  // One settlement for this design, and never the revision that was replaced.
  assert.deepEqual(
    reportedStates(canvas, designId).filter((build) => build.status === 'ready'),
    [ready],
  );
  assert.equal(canvas.deadlines.live(), 0, 'every slot was released once');
});

test('an overdue build ends its compiler process and fails the frame', async (t) => {
  const { canvas, one, two } = await twoDesigns(t);
  const receipt = await canvas.write(one, null, 'v1');
  const overdue = await canvas.fleet.compile(1);

  canvas.deadlines.expire();
  assert.equal(overdue.signal.aborted, true);
  await canvas.reported(one, 'failed');

  const build = canvas.frame(one).build;
  assert.equal(build.status, 'failed');
  assert.equal(build.status === 'failed' && build.revisionId, receipt.revisionId);
  assert.deepEqual(diagnosticCodes(canvas, one), ['build_timeout']);
  assert.match(
    build.status === 'failed' ? (build.diagnostics[0]?.message ?? '') : '',
    /longer than 15 seconds/,
  );
  assert.equal(canvas.fleet.terminated, 1, 'the overdue process was ended');
  assert.equal(canvas.deadlines.live(), 0, 'the overdue build released its slot');

  // That slot forks a fresh process, so one bad design cannot end previews.
  await canvas.write(two, null, 'v1');
  (await canvas.fleet.compile(2)).ready('artifact-two');
  await canvas.reported(two, 'ready');
  assert.equal(canvas.fleet.clients.length, 2);
});

test('a build whose commit fails leaves memory and disk agreeing', async (t) => {
  const storage = terminateAtManifestRename('before');
  const { canvas, designId, receipt } = await buildingDesign(t, { fs: storage.fs });
  const compile = await canvas.fleet.compile(1);
  const before = await savedManifest(canvas);

  storage.arm();
  compile.ready('artifact-one');
  await storage.failed;
  // The build state is derived, so the frame keeps it and the pane reads it on
  // its next snapshot. The artifact is cached too: it was written before the
  // commit that would have published the frame.
  assert.equal(canvas.frame(designId).build.status, 'ready');
  const cached = await recoverArtifact(canvas, designId, receipt.revisionId);
  assert.equal(cached?.artifactId, 'artifact-one');
  assert.match(cached?.html ?? '', /<html>/);
  // Closing waits for the refused commit to reconcile the head from disk.
  await canvas.workspace.close();

  const after = await savedManifest(canvas);
  assert.equal(after.designs[0]?.lastWorkingRevisionId, null);
  assert.equal(after.sequence, before.sequence, 'the refused commit took no sequence with it');
  assert.deepEqual(
    after.mutations.map((entry) => entry.kind),
    before.mutations.map((entry) => entry.kind),
  );
  // Memory followed disk rather than the commit it could not make.
  const head = canvas.workspace.snapshot(canvas.canvasId);
  assert.equal(head.sequence, after.sequence);
  assert.equal(head.frames[0]?.revisionId, receipt.revisionId);
  assert.deepEqual(canvas.workspace.damagedCanvasIds(), []);
});

test('a restart serves a cached artifact and rebuilds one that is gone', async (t) => {
  const { canvas, designId, receipt, elements } = await readyElementMap(t);
  const published = reportedStates(canvas, designId).find((state) => state.status === 'ready');
  assert.ok(published?.status === 'ready');
  assert.deepEqual(published.elements, elements);

  const cached = await new CanvasFiles(canvas.store.root).readBuildOutput(
    canvas.canvasId,
    `${receipt.revisionId}.json`,
  );
  assert.ok(cached);
  assert.deepEqual(JSON.parse(cached).result.elements, elements);
  // The transition persisted the pointer and nothing else: a build is not a
  // mutation, so it records no receipt and never touches the retry ledger.
  const saved = await savedManifest(canvas);
  assert.equal(saved.designs[0]?.lastWorkingRevisionId, receipt.revisionId);
  assert.deepEqual(
    saved.mutations.map((entry) => entry.kind),
    ['create', 'write'],
  );

  const reopened = await board(t, { store: canvas.store });
  assert.deepEqual(reopened.frame(designId).build, {
    status: 'ready',
    revisionId: receipt.revisionId,
    artifactId: 'artifact-one',
    elements,
    outline: { nodes: [], truncated: false },
    diagnostics: [],
    // A restored outcome is attempt zero: nothing was built in this session.
    generation: 0,
  });
  // Nothing is rebuilt, because the cache can still serve this revision.
  reopened.builds.requestRebuilds(reopened.workspace.snapshot(reopened.canvasId));
  assert.equal(reopened.fleet.held.length, 0);

  await rm(join(canvas.store.root, canvas.canvasId, 'builds', 'artifact-one.html'));
  const recovered = await board(t, { store: canvas.store });
  assert.deepEqual(recovered.frame(designId).build, { status: 'pending', generation: 0 });
  // On demand, when a reader first asks for the canvas, and not before.
  assert.equal(recovered.fleet.held.length, 0);
  recovered.builds.requestRebuilds(recovered.workspace.snapshot(recovered.canvasId));
  const rebuild = await recovered.fleet.compile(1);
  assert.equal(rebuild.input.revisionId, receipt.revisionId);
  rebuild.ready('artifact-again');
  await recovered.reported(designId, 'ready');
});

test('valid JSX with an adjacent spread serves its artifact without rebuilding', async (t) => {
  const { canvas, designId, receipt } = await readyElementMap(
    t,
    'export default function App(p){ return <div{...p}>hi</div> }',
  );
  await drained();
  const ready = canvas.frame(designId).build;

  const artifact = await recoverArtifact(canvas, designId, receipt.revisionId);
  assert.deepEqual(artifact, {
    artifactId: 'artifact-one',
    html: `<html>${receipt.revisionId}</html>`,
  });
  await drained();
  assert.deepEqual(canvas.frame(designId).build, ready);
  assert.equal(canvas.fleet.held.length, 1, 'reading a valid artifact queued no rebuild');
});

test('an in-bounds cached selection range mismatch forces a rebuild', async (t) => {
  const { canvas, designId, source, receipt } = await readyElementMap(t);

  const files = new CanvasFiles(canvas.store.root);
  const name = `${receipt.revisionId}.json`;
  const cached = await files.readBuildOutput(canvas.canvasId, name);
  assert.ok(cached);
  const damaged = JSON.parse(cached);
  damaged.result.elements[0].end -= 1;
  assert.ok(damaged.result.elements[0].end <= source.length);
  await files.writeBuildOutput(canvas.canvasId, name, JSON.stringify(damaged));

  await rebuildAfterCacheMiss(t, canvas, designId, receipt.revisionId);
});

test('ready frames keep a bounded compiler diagnostic list', async (t) => {
  const canvas = await board(t);
  const [designId] = await canvas.create('Dense');
  assert.ok(designId);
  await canvas.write(designId, null, 'dense');
  const diagnostics = Array.from({ length: 70 }, (_, index) => ({
    code: 'selection_unavailable',
    message: `Selection limit ${index}`,
  }));
  (await canvas.fleet.compile(1)).ready('artifact-dense', [], diagnostics);
  await canvas.reported(designId, 'ready');
  const build = canvas.frame(designId).build;
  assert.ok(build.status === 'ready');
  assert.deepEqual(build.elements, []);
  assert.deepEqual(build.diagnostics, diagnostics.slice(0, 64));
});

test('an oversized compiler diagnostic publishes a valid failed event and survives reopening', async (t) => {
  const { canvas, designId } = await diagnosticFailure(t, {
    message: 'x'.repeat(2049),
    file: 'main.tsx',
    line: 3,
    column: 7,
  });

  const change = canvas.changes.at(-1);
  assert.ok(change);
  assert.equal(isCanvasEvent(JSON.parse(JSON.stringify({ type: 'canvas.change', change }))), true);
  const build = canvas.frame(designId).build;
  assert.ok(build.status === 'failed');
  const [diagnostic] = build.diagnostics;
  assert.ok(diagnostic);
  assert.deepEqual(diagnostic, {
    code: 'missing_module',
    message: `${'x'.repeat(2047)}…`,
    file: 'main.tsx',
    line: 3,
    column: 7,
  });

  const reopened = await board(t, { store: canvas.store });
  assert.deepEqual(reopened.frame(designId).build, { ...build, generation: 0 });
});

test('cancelling a canvas releases its slots and reports its frames', async (t) => {
  const { canvas, one, two } = await twoDesigns(t);
  const first = await canvas.write(one, null, 'v1');
  const second = await canvas.write(two, null, 'v1');
  const running = await canvas.fleet.compile(1);
  await canvas.fleet.compile(2);

  canvas.builds.cancelCanvas(canvas.canvasId);
  assert.equal(running.signal.aborted, true);
  await canvas.reported(one, 'cancelled');
  assert.equal(canvas.deadlines.live(), 0, 'both slots were released');
  assert.deepEqual(canvas.frame(one).build, {
    status: 'cancelled',
    revisionId: first.revisionId,
    generation: 1,
  });
  assert.deepEqual(canvas.frame(two).build, {
    status: 'cancelled',
    revisionId: second.revisionId,
    generation: 1,
  });

  // The pane asking for the canvas again is what starts the work over: the
  // reserved frame, the write, the cancellation, then building once more.
  canvas.builds.requestRebuilds(canvas.workspace.snapshot(canvas.canvasId));
  await canvas.fleet.compile(4);
  assert.deepEqual(
    canvas.fleet.held
      .slice(2)
      .map((held) => held.input.revisionId)
      .sort(),
    [first.revisionId, second.revisionId].sort(),
  );
  assert.deepEqual(
    reportedStates(canvas, one)
      .map((build) => build.status)
      .slice(0, 3),
    ['pending', 'building', 'cancelled'],
  );
});

test('abandoned compilers retain both slots until exit without receiving replacement work', async (t) => {
  const threads = mockCompilerThreads(t);
  const builds = new CanvasBuilds({
    compiler: () => new CompilerWorker(),
    deadline: fakeDeadlines().deadline,
  });
  const canvas = await buildHost(t, builds);
  canvas.revisions.set('cv_01/dsg_hey', 'rev_01');
  canvas.revisions.set('cv_01/dsg_two', 'rev_02');
  try {
    builds.enqueue('cv_01', 'dsg_hey', 'rev_01');
    builds.enqueue('cv_01', 'dsg_two', 'rev_02');
    await drained();
    const abandoned = threads[0];
    const other = threads[1];
    assert.ok(abandoned && other);
    builds.cancelCanvas('cv_01');
    await drained();
    assert.deepEqual(
      abandoned.requests.map((request) => request.type),
      ['compile', 'cancel', 'shutdown'],
      'cooperative cancellation retains a bounded termination route',
    );

    builds.enqueue('cv_01', 'dsg_hey', 'rev_01');
    builds.enqueue('cv_01', 'dsg_two', 'rev_02');
    await drained();
    assert.equal(threads.length, 2, 'abandoned threads still consume both compiler slots');
    assert.equal(builds.stateOf('cv_01', 'dsg_hey').status, 'pending');
    assert.equal(builds.stateOf('cv_01', 'dsg_two').status, 'pending');
    t.mock.timers.tick(2_000);
    await drained();
    assert.equal(abandoned.terminated, true);
    assert.equal(other.terminated, true);
    assert.equal(threads.length, 2, 'asking to terminate does not release a slot');
    abandoned.exit();
    await drained();
    const replacement = threads[2];
    assert.ok(replacement, 'an exited slot starts a different compiler');
    assert.equal(threads.length, 3, 'one exit admits exactly one replacement');
    assert.deepEqual(
      replacement.requests.map((request) => request.type),
      ['compile'],
    );
    assert.deepEqual(
      abandoned.requests.map((request) => request.type),
      ['compile', 'cancel', 'shutdown'],
    );
    assert.deepEqual(
      other.requests.map((request) => request.type),
      ['compile', 'cancel', 'shutdown'],
    );
    assert.equal(replacement.terminated, false, 'abandoned work cannot end its replacement');
    other.exit();
    await drained();
    assert.equal(threads.length, 4, 'the second exit admits the remaining replacement');
    assert.equal(threads.filter((thread) => !thread.exited).length, 2);
  } finally {
    const closing = builds.close();
    await drained();
    for (const thread of threads) thread.exit();
    await closing;
  }
});

test('close starts compiler termination before held artifact storage settles', async (t) => {
  const storage = holdBuildOutput();
  const { canvas, designId } = await buildingDesign(t, { fs: storage.fs });
  const compile = await canvas.fleet.compile(1);
  storage.arm();
  compile.ready('artifact-one');
  await storage.reached;
  let closed = false;
  const closing = canvas.builds.close().then(() => {
    closed = true;
  });
  const repeated = canvas.builds.close();
  try {
    assert.equal(canvas.fleet.terminated, 1, 'termination starts while storage is still held');
    await drained();
    assert.equal(closed, false, 'close still owns the held run');
  } finally {
    storage.release();
    await Promise.all([closing, repeated]);
  }
  assert.equal(canvas.fleet.ended.length, 1, 'concurrent closes terminate the compiler once');
  assert.equal(
    reportedStates(canvas, designId).some((build) => build.status === 'ready'),
    false,
  );
  assert.equal((await savedManifest(canvas)).designs[0]?.lastWorkingRevisionId, null);
});

test('close cancels a ready build at the final manifest publication gate', async (t) => {
  const held = holdBuildManifest();
  const { canvas, designId } = await buildingDesign(t, { fs: held.fs });
  const compile = await canvas.fleet.compile(1);
  held.arm();
  compile.ready('artifact-one');
  await held.reached;
  let closed = false;
  const closing = canvas.builds.close().then(() => {
    closed = true;
  });
  try {
    await drained();
    assert.equal(closed, false, 'close still owns the held publication run');
  } finally {
    held.release();
    await closing;
  }
  assert.equal(
    reportedStates(canvas, designId).some((build) => build.status === 'ready'),
    false,
    'no ready change lands after close begins',
  );
  assert.equal((await savedManifest(canvas)).designs[0]?.lastWorkingRevisionId, null);
});

test('an artifact that lands after a newer attempt failed is not resurrected', async (t) => {
  const storage = holdBuildOutput();
  const { canvas, designId, receipt } = await buildingDesign(t, { fs: storage.fs });
  const stale = await canvas.fleet.compile(1);

  // The first attempt is saving its artifact when it loses the frame.
  storage.arm();
  stale.ready('artifact-stale');
  await storage.reached;
  canvas.builds.cancelCanvas(canvas.canvasId);
  await canvas.reported(designId, 'cancelled');
  canvas.builds.requestRebuilds(canvas.workspace.snapshot(canvas.canvasId));
  const current = await canvas.fleet.compile(2);
  assert.equal(current.input.revisionId, receipt.revisionId);
  current.failed('syntax_error');
  await canvas.reported(designId, 'failed');

  assert.equal(canvas.frame(designId).build.status, 'failed');

  // Only now does the first attempt finish writing, under the newer outcome.
  // Closing drains it, which is what a restart would wait for too.
  storage.release();
  await canvas.builds.close();

  const reopened = await board(t, { store: canvas.store });
  assert.equal(reopened.frame(designId).build.status, 'failed', 'the cache kept the newer outcome');
});

test('an outcome that loses its frame while it writes takes its file back', async (t) => {
  const storage = holdOutcomeWrite();
  const { canvas, designId, receipt } = await buildingDesign(t, { fs: storage.fs });
  const first = await canvas.fleet.compile(1);

  storage.arm();
  first.ready('artifact-one');
  await storage.reached;

  // The frame is cancelled and rebuilt while that outcome is being placed, and
  // the replacement fails. Its commit queues behind the one that is paused, so
  // the paused one has to find its frame gone and leave nothing behind.
  canvas.builds.cancelCanvas(canvas.canvasId);
  canvas.builds.requestRebuilds(canvas.workspace.snapshot(canvas.canvasId));
  const replacement = await canvas.fleet.compile(2);
  assert.equal(replacement.input.revisionId, receipt.revisionId);
  replacement.failed('syntax_error');

  storage.release();
  await canvas.reported(designId, 'failed');

  assert.deepEqual(canvas.frame(designId).build, {
    status: 'failed',
    revisionId: receipt.revisionId,
    diagnostics: [{ code: 'syntax_error', message: COMPILE_FAILED }],
    lastWorkingRevisionId: null,
    generation: 2,
  });
  assert.equal(
    reportedStates(canvas, designId).some((build) => build.status === 'ready'),
    false,
    'the abandoned success was never published',
  );
  const saved = await savedManifest(canvas);
  assert.equal(saved.designs[0]?.lastWorkingRevisionId, null);
  const outcome = await new CanvasFiles(canvas.store.root).readBuildOutput(
    canvas.canvasId,
    `${receipt.revisionId}.json`,
  );
  assert.match(outcome ?? '', /"status":"failed"/);

  await canvas.builds.close();
  const reopened = await board(t, { store: canvas.store });
  assert.equal(reopened.frame(designId).build.status, 'failed');
});

test('an outcome the manifest never vouched for is not restored', async (t) => {
  const storage = holdOutcomeWrite({ refuseRemoval: true });
  const { canvas, designId, receipt } = await buildingDesign(t, { fs: storage.fs });
  const first = await canvas.fleet.compile(1);

  storage.arm();
  first.ready('artifact-one');
  await storage.reached;
  const closing = canvas.builds.close();
  storage.release();
  await closing;

  // Nothing published, and the removal that would have taken the file back was
  // refused, so the cache is left holding an outcome for an unpublished build.
  assert.equal((await savedManifest(canvas)).designs[0]?.lastWorkingRevisionId, null);
  const files = new CanvasFiles(canvas.store.root);
  assert.deepEqual(
    [...(await files.listBuildOutputs(canvas.canvasId))].sort(),
    ['artifact-one.html', `${receipt.revisionId}.json`].sort(),
  );

  // The manifest decides, so no pointer means no preview, whatever is on disk.
  await rebuildAfterCacheMiss(t, canvas, designId, receipt.revisionId);
});

test('an outcome that cannot be read is a cache miss, not a failed open', async (t) => {
  const { canvas, designId, receipt } = await buildingDesign(t);
  (await canvas.fleet.compile(1)).ready('artifact-one');
  await canvas.reported(designId, 'ready');
  await canvas.builds.close();

  // The outcome is saved and vouched for, and unreadable when it is wanted.
  await rebuildAfterCacheMiss(t, canvas, designId, receipt.revisionId, {
    fs: refuseOutcomeReads(),
  });
});

test('closing waits for a termination it has already started', async (t) => {
  const { canvas } = await buildingDesign(t);
  await canvas.fleet.compile(1);

  canvas.fleet.holdTerminations();
  canvas.deadlines.expire();
  const closing = canvas.builds.close().then(() => canvas.fleet.ended.push('closed'));
  // A yield past every pending microtask: a close that did not wait for the
  // termination it started would already have finished here.
  await drained();
  assert.deepEqual(canvas.fleet.ended, []);

  canvas.fleet.releaseTerminations();
  await closing;
  assert.deepEqual(canvas.fleet.ended, ['client-1', 'closed']);
});

test('a rebuild sweep from an old projection leaves the current state alone', async (t) => {
  const canvas = await board(t);
  const [one, two, three] = await canvas.create('One', 'Two', 'Three');
  assert.ok(one && two && three);
  // Both slots are busy, so the third frame is published as pending.
  await canvas.write(one, null, 'v1');
  await canvas.write(two, null, 'v1');
  const queued = await canvas.write(three, null, 'v1');
  const stale = canvas.workspace.snapshot(canvas.canvasId);
  assert.deepEqual(canvas.frame(three).build, { status: 'pending', generation: 0 });

  // Let it build, then move it on to a revision that projection never saw.
  (await canvas.fleet.compile(1)).ready('artifact-one');
  (await canvas.fleet.compile(3)).ready('artifact-three');
  await canvas.reported(three, 'ready');
  const current = await canvas.write(three, queued.revisionId, 'v2');
  (await canvas.fleet.compile(4)).ready('artifact-current');
  await canvas.reported(three, 'ready');
  // A frame publishes its outcome before it releases its slot, so the sweep
  // below has to meet a frame that is only holding its revision.
  await drained();

  canvas.builds.requestRebuilds(stale);
  assert.deepEqual(
    canvas.frame(three).build,
    readyState(current.revisionId, 'artifact-current', 2),
  );
  assert.equal(canvas.fleet.held.length, 4, 'nothing was rebuilt for a revision that is gone');
});

test('a design that leaves its canvas mid-build publishes nothing', async (t) => {
  const { canvas, fleet, deadlines, builds } = await controlledBuildHost(t);
  for (const designId of ['one', 'two', 'three'])
    canvas.revisions.set(`cv_01/${designId}`, `rev_${designId}`);

  for (const designId of ['one', 'two', 'three'])
    builds.enqueue('cv_01', designId, `rev_${designId}`);
  const held = await fleet.compile(1);
  // Task 6's delete removes the frame while its build is still running.
  canvas.revisions.delete('cv_01/one');
  held.ready('artifact-orphan');
  // The slot it held is the one the waiting design starts on, and the registry
  // is still open: only deletion decided this build's outcome.
  const next = await fleet.compile(3);
  assert.equal(next.input.designId, 'three');

  assert.equal(
    canvas.committed.some((entry) => entry.startsWith('cv_01/one:')),
    false,
    'nothing was published for the design that left',
  );
  assert.deepEqual(builds.stateOf('cv_01', 'one'), { status: 'pending', generation: 0 });
  assert.deepEqual([...(await canvas.files.listBuildOutputs('cv_01'))], []);
  assert.equal(deadlines.live(), 2, 'the orphaned build released its slot and its deadline');
});

test('one design ID on two canvases keeps two build states', async (t) => {
  const { canvas, fleet, builds } = await controlledBuildHost(t, [
    { canvasId: 'cv_01', designId: 'dsg_hey', revisionId: 'rev_01' },
    { canvasId: 'cv_02', designId: 'dsg_hey', revisionId: 'rev_02' },
  ]);

  builds.enqueue('cv_01', 'dsg_hey', 'rev_01');
  builds.enqueue('cv_02', 'dsg_hey', 'rev_02');
  (await fleet.compile(1)).ready('artifact-one');
  (await fleet.compile(2)).failed('syntax_error');
  await canvas.settled('cv_01/dsg_hey:ready');
  await canvas.settled('cv_02/dsg_hey:failed');

  // Each canvas kept its own state and its own outcome.
  assert.deepEqual(builds.stateOf('cv_01', 'dsg_hey'), readyState('rev_01', 'artifact-one', 1));
  assert.equal(builds.stateOf('cv_02', 'dsg_hey').status, 'failed');
  assert.deepEqual([...(await canvas.files.listBuildOutputs('cv_01'))].sort(), [
    'artifact-one.html',
    'rev_01.json',
  ]);
  assert.match(
    (await canvas.files.readBuildOutput('cv_02', 'rev_02.json')) ?? '',
    /"status":"failed"/,
  );
});
