import assert from 'node:assert/strict';
import { readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { isCanvasEvent } from '@droidex/protocol/wire';
import type { ServerEvent, CanvasCommand, RevisionSummary, SourceFiles } from '@droidex/protocol';
import { canvasCommandHandler } from '../testing/canvasBridgeSupport.js';
import { board } from '../testing/canvasBuildSupport.js';
import { canvasRoot, observedFileSystem, quietBuilds } from '../testing/canvasStorageSupport.js';
import { deferred } from '../testing/deferred.js';
import { CanvasWorkspace } from './CanvasWorkspace.js';
import { CanvasFiles, type CanvasFileSystem } from './canvasFiles.js';
import { CanvasScopes } from './canvasScopes.js';
import type { CanvasScope } from './canvasScopes.js';
import { CANVAS_LIMITS } from './schema.js';

const designSystem = { id: 'droidex', version: 1, mode: 'light' } as const;

function saved(summary: RevisionSummary | undefined) {
  assert.ok(summary?.state === 'saved');
  return summary;
}

async function harness(t: TestContext, fs?: CanvasFileSystem) {
  const root = await canvasRoot(t);
  const scopes = new CanvasScopes();
  const builds = quietBuilds();
  const deps = {
    isChatKnown: () => true,
    isScopeActive: (scopeId: string) => scopes.isScopeActive(scopeId),
    bindScopeCanvas: () => undefined,
    fs,
  };
  const workspace = await CanvasWorkspace.open(root, builds, deps);
  t.after(async () => {
    await builds.close();
    await workspace.close();
  });
  const { canvasId } = await workspace.createCanvas('app-1', 'create-canvas');
  const scope: Extract<CanvasScope, { origin: 'user' }> = {
    origin: 'user',
    scopeId: 'user-1',
    appSessionId: 'app-1',
    canvasId,
    allowedDesignIds: 'canvas',
  };
  scopes.register(scope);
  const created = await workspace.create(scope, {
    mutationId: 'create',
    frames: [{ name: 'Hey', width: 720, height: 720, designSystem }],
  });
  const designId = created.frames[0]?.designId;
  assert.ok(designId);
  const write = (
    mutationId: string,
    expectedRevisionId: string | null,
    files: SourceFiles,
    deletedPaths: string[] = [],
    author: CanvasScope = scope,
  ) => workspace.write(author, { mutationId, designId, expectedRevisionId, files, deletedPaths });
  return { root, scopes, builds, deps, workspace, canvasId, scope, designId, write };
}

test('history pages committed revisions newest first with safe authors and pinned systems', async (t) => {
  const canvas = await harness(t);
  const { workspace, scope, canvasId, designId } = canvas;
  const first = await canvas.write('one', null, { 'main.tsx': 'one' });
  const agent: CanvasScope = {
    origin: 'turn',
    scopeId: 'private internal scope / never displayed',
    appSessionId: 'agent-1',
    generation: 1,
    canvasId,
    context: { designs: [], elements: [], designSystem },
    allowedDesignIds: 'canvas',
  };
  canvas.scopes.register(agent);
  const second = await canvas.write('two', first.revisionId, { 'main.tsx': 'two' }, [], agent);
  await workspace.arrange(scope, {
    mutationId: 'move',
    frames: [
      { designId, expectedLayoutVersion: 0, rect: { x: 100, y: 0, width: 720, height: 720 } },
    ],
  });
  const third = await workspace.write(scope, {
    mutationId: 'three',
    designId,
    expectedRevisionId: second.revisionId,
    files: { 'main.tsx': 'three' },
    deletedPaths: [],
    designSystem: { ...designSystem, version: 2, mode: 'dark' },
  });
  const page = await workspace.history.listRevisions(canvasId, designId, { limit: 2 });
  assert.deepEqual(
    page.map((revision) => [revision.revisionId, revision.sequence]),
    [
      [third.revisionId, third.sequence],
      [second.revisionId, second.sequence],
    ],
  );
  assert.deepEqual(
    page.map((revision) => revision.version),
    [3, 2],
  );
  assert.deepEqual(page[0]?.author, { kind: 'user' });
  assert.deepEqual(saved(page[0]).designSystem, { ...designSystem, version: 2, mode: 'dark' });
  assert.ok(page[1]?.author.kind === 'agent');
  assert.match(page[1].author.scopeRef, /^scope-[0-9a-f]{64}$/);
  assert.ok(page.every((revision) => saved(revision).createdAt > 0));
  assert.ok(page.every((revision) => revision.mutationKind === 'write'));
  assert.deepEqual(
    (
      await workspace.history.listRevisions(canvasId, designId, {
        limit: 2,
        before: second.sequence,
      })
    ).map((revision) => revision.revisionId),
    [first.revisionId],
  );
  assert.deepEqual(
    await workspace.history.listRevisions(canvasId, designId, { limit: 2, before: first.sequence }),
    [],
  );
  // Retry receipts may retire without retiring the canonical commit index.
  const files = new CanvasFiles(canvas.root);
  const loaded = await files.loadManifest(canvasId);
  assert.ok(loaded.state === 'loaded');
  loaded.manifest.mutations = [];
  await files.writeManifest(loaded.manifest, () => undefined);
  // The writer lease admits one open workspace per storage root.
  await canvas.workspace.close();
  const reopenedBuilds = quietBuilds();
  const reopened = await CanvasWorkspace.open(canvas.root, reopenedBuilds, canvas.deps);
  t.after(async () => {
    await reopenedBuilds.close();
    await reopened.close();
  });
  assert.deepEqual(
    (await reopened.history.listRevisions(canvasId, designId, { limit: 50 })).map(
      (revision) => revision.revisionId,
    ),
    [third.revisionId, second.revisionId, first.revisionId],
  );
});

test('diff reports canonical added, removed and modified files without moving the head', async (t) => {
  const canvas = await harness(t);
  const first = await canvas.write('one', null, {
    'main.tsx': 'first\nkeep\n',
    'removed.txt': 'remove',
    'same.txt': 'same',
  });
  const second = await canvas.write(
    'two',
    first.revisionId,
    { 'main.tsx': 'second\nkeep\n', 'added.txt': 'add\n' },
    ['removed.txt'],
  );
  const diff = await canvas.workspace.history.diffRevisions(
    canvas.canvasId,
    canvas.designId,
    first.revisionId,
    second.revisionId,
  );
  assert.deepEqual(
    diff.files.map((file) => [file.path, file.kind, file.truncated]),
    [
      ['added.txt', 'added', false],
      ['main.tsx', 'modified', false],
      ['removed.txt', 'removed', false],
    ],
  );
  assert.equal(diff.files[0]?.diff, '--- /dev/null\n+++ b/added.txt\n@@ -0,0 +1,1 @@\n+add\n');
  assert.equal(
    diff.files[1]?.diff,
    '--- a/main.tsx\n+++ b/main.tsx\n@@ -1,2 +1,2 @@\n-first\n+second\n keep\n',
  );
  assert.match(diff.files[2]?.diff ?? '', /-remove\n\\ No newline at end of file\n$/);
  assert.equal(
    (
      await canvas.workspace.history.readRevisionFiles(
        canvas.canvasId,
        canvas.designId,
        first.revisionId,
      )
    )['main.tsx'],
    'first\nkeep\n',
  );
  assert.equal(canvas.workspace.snapshot(canvas.canvasId).sequence, second.sequence);
  assert.deepEqual(
    (
      await canvas.workspace.history.diffRevisions(
        canvas.canvasId,
        canvas.designId,
        second.revisionId,
        second.revisionId,
      )
    ).files,
    [],
  );
});

test('diff truncation respects the total UTF-8 cap across files and keeps every changed path', async (t) => {
  const canvas = await harness(t);
  const source = '界'.repeat(100) + '\n';
  // A revision has to be a design; the entry stays unchanged, so it is no part of the diff.
  const first = await canvas.write('one', null, {
    'main.tsx': 'export default () => null;\n',
    'a.txt': source.repeat(800),
    'b.txt': source.repeat(800),
  });
  const second = await canvas.write('two', first.revisionId, {
    'a.txt': source.replace('界', '語').repeat(800),
    'b.txt': source.replace('界', '字').repeat(800),
  });
  const diff = await canvas.workspace.history.diffRevisions(
    canvas.canvasId,
    canvas.designId,
    first.revisionId,
    second.revisionId,
  );
  // Each cut file says so, so a reader never mistakes a cut diff for a short one.
  assert.deepEqual(
    diff.files.map((file) => [file.path, file.kind, file.truncated]),
    [
      ['a.txt', 'modified', true],
      ['b.txt', 'modified', true],
    ],
  );
  const bytes = diff.files.reduce((total, file) => total + Buffer.byteLength(file.diff, 'utf8'), 0);
  assert.ok(bytes <= CANVAS_LIMITS.maxRevisionDiffBytes);
  assert.ok(bytes > CANVAS_LIMITS.maxRevisionDiffBytes - 1000);
  assert.ok(diff.files.every((file) => file.diff.endsWith('\n')));
});

test('build status belongs to the exact cached revision, including misses and failed outcomes', async (t) => {
  const canvas = await board(t);
  const [designId] = await canvas.create('Hey');
  assert.ok(designId);
  const first = await canvas.write(designId, null, 'one');
  const history = async () =>
    (await canvas.workspace.history.listRevisions(canvas.canvasId, designId, { limit: 50 })).map(
      (revision) => saved(revision).buildStatus,
    );
  assert.deepEqual(await history(), ['building']);
  const ready = canvas.reported(designId, 'ready');
  (await canvas.fleet.compile(1)).ready('artifact-one');
  await ready;
  assert.deepEqual(await history(), ['ready']);
  const second = await canvas.write(designId, first.revisionId, 'two');
  assert.deepEqual(await history(), ['building', 'ready']);
  const failed = canvas.reported(designId, 'failed');
  (await canvas.fleet.compile(2)).failed('invalid_source');
  await failed;
  assert.deepEqual(await history(), ['failed', 'ready']);
  const builds = join(canvas.store.root, canvas.canvasId, 'builds');
  await rm(join(builds, `${first.revisionId}.json`));
  // A stale artifact alone cannot prove readiness, and only the head is ever rebuilt.
  assert.deepEqual(await history(), ['failed', 'unbuilt']);
  await writeFile(join(builds, `${second.revisionId}.json`), '{ damaged cache');
  assert.deepEqual(await history(), ['building', 'unbuilt']);
  // A revision superseded before its build ran is never built, so it is not "building".
  const third = await canvas.write(designId, second.revisionId, 'three');
  await canvas.write(designId, third.revisionId, 'four');
  assert.deepEqual(await history(), ['building', 'unbuilt', 'unbuilt', 'unbuilt']);
});

test('switching shows an earlier revision without adding one, and the next edit builds on it', async (t) => {
  const canvas = await harness(t);
  const first = await canvas.write('one', null, { 'main.tsx': 'one', 'original.txt': 'original' });
  const second = await canvas.workspace.write(canvas.scope, {
    mutationId: 'two',
    designId: canvas.designId,
    expectedRevisionId: first.revisionId,
    files: { 'main.tsx': 'two', 'later.txt': 'later' },
    deletedPaths: ['original.txt'],
    designSystem: { ...designSystem, version: 2 },
  });
  const third = await canvas.write('three', second.revisionId, { 'main.tsx': 'three' });
  const input = {
    mutationId: 'switch',
    designId: canvas.designId,
    revisionId: first.revisionId,
    expectedRevisionId: third.revisionId,
  };
  const switched = await canvas.workspace.switchRevision(canvas.scope, input);
  assert.deepEqual(switched, {
    designId: canvas.designId,
    revisionId: first.revisionId,
    sequence: third.sequence + 1,
  });
  const frame = canvas.workspace.snapshot(canvas.canvasId).frames[0];
  assert.equal(frame?.revisionId, first.revisionId);
  assert.deepEqual(frame.designSystem, designSystem);
  assert.ok(frame.build.status === 'building' || frame.build.status === 'cancelled');
  const versions = async (workspace: CanvasWorkspace) =>
    (await workspace.history.listRevisions(canvas.canvasId, canvas.designId, { limit: 50 })).map(
      (revision) => [revision.revisionId, revision.version],
    );
  assert.deepEqual(await versions(canvas.workspace), [
    [third.revisionId, 3],
    [second.revisionId, 2],
    [first.revisionId, 1],
  ]);

  const later = await canvas.write('four', first.revisionId, { 'main.tsx': 'four' });
  assert.deepEqual(
    { ...(await canvas.workspace.readFiles(canvas.canvasId, later)) },
    { 'main.tsx': 'four', 'original.txt': 'original' },
  );
  // The writer lease admits one open workspace per storage root.
  await canvas.workspace.close();
  const reopenedBuilds = quietBuilds();
  const reopened = await CanvasWorkspace.open(canvas.root, reopenedBuilds, canvas.deps);
  t.after(async () => {
    await reopenedBuilds.close();
    await reopened.close();
  });
  const metadata = await reopened.history.readRevisionMetadata(
    canvas.canvasId,
    canvas.designId,
    later.revisionId,
  );
  assert.equal(metadata.parentRevisionId, first.revisionId);
  assert.deepEqual(await versions(reopened), [
    [later.revisionId, 4],
    [third.revisionId, 3],
    [second.revisionId, 2],
    [first.revisionId, 1],
  ]);
  // A retry answers its first receipt and leaves the later edit on show.
  assert.deepEqual(await reopened.switchRevision(canvas.scope, input), switched);
  assert.equal(reopened.snapshot(canvas.canvasId).frames[0]?.revisionId, later.revisionId);
  await assert.rejects(
    reopened.switchRevision(canvas.scope, { ...input, revisionId: second.revisionId }),
    { code: 'invalid_input' },
  );
  await assert.rejects(
    reopened.switchRevision(canvas.scope, {
      ...input,
      mutationId: 'switch-unknown',
      revisionId: 'not-a-revision',
      expectedRevisionId: later.revisionId,
    }),
    { code: 'invalid_input' },
  );
});

test('switch CAS rejects a concurrent head change without spending its ID', async (t) => {
  const reached = deferred();
  const release = deferred();
  let selectedPath: string | null = null;
  const canvas = await harness(
    t,
    observedFileSystem(async (operation, path) => {
      if (operation !== 'open' || selectedPath === null || !path.endsWith(selectedPath)) return;
      selectedPath = null;
      reached.resolve();
      await release.promise;
    }),
  );
  const first = await canvas.write('one', null, { 'main.tsx': 'one' });
  const second = await canvas.write('two', first.revisionId, { 'main.tsx': 'two' });
  const input = {
    mutationId: 'switch',
    designId: canvas.designId,
    revisionId: first.revisionId,
    expectedRevisionId: second.revisionId,
  };
  selectedPath = join(canvas.canvasId, 'revisions', first.revisionId, 'revision.json');
  const switching = canvas.workspace.switchRevision(canvas.scope, input);
  await reached.promise;
  const third = await canvas.write('three', second.revisionId, { 'main.tsx': 'three' });
  release.resolve();
  await assert.rejects(switching, { code: 'revision_conflict' });
  assert.equal(canvas.workspace.snapshot(canvas.canvasId).frames[0]?.revisionId, third.revisionId);
  const switched = await canvas.workspace.switchRevision(canvas.scope, {
    ...input,
    expectedRevisionId: third.revisionId,
  });
  assert.equal(switched.revisionId, first.revisionId);
  assert.equal(canvas.workspace.snapshot(canvas.canvasId).frames[0]?.revisionId, first.revisionId);
});

test('undo and redo switch one design between two revisions and touch nothing else', async (t) => {
  const canvas = await harness(t);
  const { workspace, scope, canvasId, designId } = canvas;
  const created = await workspace.create(scope, {
    mutationId: 'create-other',
    frames: [{ name: 'Other', width: 720, height: 720, designSystem }],
  });
  const otherId = created.frames[0]?.designId;
  assert.ok(otherId);
  await workspace.write(scope, {
    mutationId: 'other',
    designId: otherId,
    expectedRevisionId: null,
    files: { 'main.tsx': 'other' },
    deletedPaths: [],
  });
  const before = await canvas.write('one', null, { 'main.tsx': 'one' });
  const after = await canvas.write('two', before.revisionId, { 'main.tsx': 'two' });
  const revisions = join(canvas.root, canvasId, 'revisions');
  const stored = await readdir(revisions);
  const frameOf = (id: string) => {
    const frame = workspace.snapshot(canvasId).frames.find((each) => each.designId === id);
    assert.ok(frame);
    // Builds run on their own clock; the rest is what a switch could change.
    return { ...frame, build: null };
  };
  const other = frameOf(otherId);
  const versions = async (id: string) =>
    (await workspace.history.listRevisions(canvasId, id, { limit: 50 })).map(
      (revision) => revision.revisionId,
    );
  const otherVersions = await versions(otherId);

  const step = (mutationId: string, revisionId: string, expectedRevisionId: string) =>
    workspace.switchRevision(scope, { mutationId, designId, revisionId, expectedRevisionId });
  await step('undo', before.revisionId, after.revisionId);
  assert.equal(frameOf(designId).revisionId, before.revisionId);
  await step('redo', after.revisionId, before.revisionId);
  assert.equal(frameOf(designId).revisionId, after.revisionId);

  assert.deepEqual(frameOf(otherId), other);
  assert.deepEqual(await versions(otherId), otherVersions);
  assert.deepEqual(await versions(designId), [after.revisionId, before.revisionId]);
  assert.deepEqual(await readdir(revisions), stored);
});
test('a removed design refuses history and switching until Undo brings its history back', async (t) => {
  const canvas = await harness(t);
  const { workspace, scope, canvasId, designId } = canvas;
  const revision = await canvas.write('one', null, { 'main.tsx': 'one' });
  const { undoId } = await workspace.removeFrames(scope, 'remove', [designId]);
  const input = {
    mutationId: 'switch',
    designId,
    revisionId: revision.revisionId,
    expectedRevisionId: revision.revisionId,
  };
  await assert.rejects(workspace.history.listRevisions(canvasId, designId, { limit: 50 }), {
    code: 'not_found',
  });
  await assert.rejects(workspace.switchRevision(scope, input), { code: 'not_found' });
  assert.deepEqual(await readdir(join(canvas.root, canvasId, 'revisions')), [revision.revisionId]);
  await workspace.undoRemoval(scope, 'undo', undoId);
  assert.deepEqual(
    (await workspace.history.listRevisions(canvasId, designId, { limit: 50 })).map(
      (entry) => entry.revisionId,
    ),
    [revision.revisionId],
  );
});

test('history and source reads exclude orphan revisions left by a refused manifest commit', async (t) => {
  let failing = false;
  const canvas = await harness(
    t,
    observedFileSystem((operation, path) => {
      if (failing && operation === 'rename' && path.endsWith('manifest.json')) {
        failing = false;
        throw new Error('disk full');
      }
    }),
  );
  const first = await canvas.write('one', null, { 'main.tsx': 'one' });
  failing = true;
  await assert.rejects(canvas.write('orphan', first.revisionId, { 'main.tsx': 'orphan' }), {
    code: 'storage_failed',
  });
  const revisions = await readdir(join(canvas.root, canvas.canvasId, 'revisions'));
  assert.equal(revisions.length, 2);
  const orphan = revisions.find((revisionId) => revisionId !== first.revisionId);
  assert.ok(orphan);
  const events: ServerEvent[] = [];
  const { handle } = canvasCommandHandler({
    ready: Promise.resolve(canvas.workspace),
    scopes: canvas.scopes,
    builds: canvas.builds,
    events,
    root: canvas.root,
  });
  await handle({
    type: 'canvas.readSource',
    requestId: 'read-orphan',
    canvasId: canvas.canvasId,
    designId: canvas.designId,
    revisionId: orphan,
  });
  const read = events.find((event) => event.type === 'canvas.result');
  assert.ok(read?.type === 'canvas.result' && !read.ok && read.error.code === 'invalid_input');
  assert.deepEqual(
    (
      await canvas.workspace.history.listRevisions(canvas.canvasId, canvas.designId, { limit: 50 })
    ).map((revision) => revision.revisionId),
    [first.revisionId],
  );
});

test('a damaged saved revision is listed as damaged without failing its page', async (t) => {
  const canvas = await harness(t);
  const first = await canvas.write('one', null, { 'main.tsx': 'one' });
  const second = await canvas.write('two', first.revisionId, { 'main.tsx': 'two' });
  const third = await canvas.write('three', second.revisionId, { 'main.tsx': 'three' });
  await rm(join(canvas.root, canvas.canvasId, 'revisions', second.revisionId, 'revision.json'));
  const page = await canvas.workspace.history.listRevisions(canvas.canvasId, canvas.designId, {
    limit: 50,
  });
  assert.deepEqual(
    page.map((revision) => [revision.revisionId, revision.state]),
    [
      [third.revisionId, 'saved'],
      [second.revisionId, 'damaged'],
      [first.revisionId, 'saved'],
    ],
  );
  assert.ok(
    isCanvasEvent({
      type: 'canvas.result',
      requestId: 'list',
      ok: true,
      reply: { kind: 'revisions', revisions: page },
    }),
  );
});

test('history bridge validates bounded reads and authorizes switching through the attached chat', async (t) => {
  const canvas = await harness(t);
  const first = await canvas.write('one', null, { 'main.tsx': 'one' });
  const second = await canvas.write('two', first.revisionId, { 'main.tsx': 'two' });
  const events: ServerEvent[] = [];
  const { handle } = canvasCommandHandler({
    ready: Promise.resolve(canvas.workspace),
    scopes: canvas.scopes,
    builds: canvas.builds,
    events,
    root: canvas.root,
  });
  const request = async (command: CanvasCommand | Record<string, unknown>) => {
    await handle(command);
    const reply = events.find(
      (event) => event.type === 'canvas.result' && event.requestId === command.requestId,
    );
    assert.ok(reply?.type === 'canvas.result');
    assert.ok(isCanvasEvent(reply));
    return reply;
  };
  const target = { canvasId: canvas.canvasId, designId: canvas.designId };
  const listed = await request({
    type: 'canvas.listRevisions',
    requestId: 'list',
    ...target,
    page: { limit: 2 },
  });
  assert.ok(listed.ok && listed.reply.kind === 'revisions' && listed.reply.revisions.length === 2);
  const read = await request({
    type: 'canvas.readSource',
    requestId: 'read',
    ...target,
    revisionId: first.revisionId,
  });
  assert.ok(read.ok && read.reply.kind === 'source' && read.reply.files['main.tsx'] === 'one');
  const diff = await request({
    type: 'canvas.diffRevisions',
    requestId: 'diff',
    ...target,
    from: first.revisionId,
    to: second.revisionId,
  });
  assert.ok(diff.ok && diff.reply.kind === 'revisionDiff' && diff.reply.diff.files.length === 1);
  const input = {
    mutationId: 'switch',
    designId: canvas.designId,
    revisionId: first.revisionId,
    expectedRevisionId: second.revisionId,
  };
  const switched = await request({
    type: 'canvas.switchRevision',
    requestId: 'switch',
    canvasId: canvas.canvasId,
    appSessionId: 'app-1',
    input,
  });
  assert.ok(switched.ok && switched.reply.kind === 'written');
  const invalid = await request({
    type: 'canvas.listRevisions',
    requestId: 'bad-page',
    ...target,
    page: { limit: 51 },
  });
  assert.ok(!invalid.ok && invalid.error.code === 'invalid_input');
  const badPath = await request({
    type: 'canvas.diffRevisions',
    requestId: 'bad-path',
    ...target,
    from: '../escape',
    to: second.revisionId,
  });
  assert.ok(!badPath.ok && badPath.error.code === 'invalid_input');
  const detached = await request({
    type: 'canvas.switchRevision',
    requestId: 'unattached',
    canvasId: canvas.canvasId,
    appSessionId: 'other-app',
    input,
  });
  assert.ok(!detached.ok && detached.error.code === 'scope_expired');
});
