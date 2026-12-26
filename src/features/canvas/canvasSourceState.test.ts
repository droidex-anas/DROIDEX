import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canvasSourceReducer,
  conflictPaths,
  dirtyPaths,
  emptyCanvasSourceState,
  isSaving,
  openFrameSource,
  pendingWrite,
  saveFailure,
  sourcePaths,
  sourceText,
  submittedWrite,
  unsavedFrameIds,
  type CanvasSourceAction,
  type CanvasSourceState,
} from './canvasSourceState';

const ENTRY = 'App.tsx';
const STYLES = 'styles.css';
const MUTATION = 'mut_1';

function run(state: CanvasSourceState, ...actions: CanvasSourceAction[]): CanvasSourceState {
  return actions.reduce(canvasSourceReducer, state);
}

/** A panel open on one frame, showing its first revision. */
function opened(files: Record<string, string> = { [ENTRY]: 'const a = 1;\n' }): CanvasSourceState {
  return run(
    emptyCanvasSourceState,
    { type: 'openSourcePanel', designId: 'hey' },
    { type: 'loaded', designId: 'hey', revisionId: 'rev_1', files, diagnostics: [] },
  );
}

test('a remote revision of a dirty file conflicts and keeps both texts', () => {
  const state = run(
    opened(),
    { type: 'edit', path: ENTRY, text: 'mine\n' },
    {
      type: 'loaded',
      designId: 'hey',
      revisionId: 'rev_2',
      files: { [ENTRY]: 'theirs\n' },
      diagnostics: [],
    },
  );
  const source = openFrameSource(state);
  assert.deepEqual(conflictPaths(source), [ENTRY]);
  // Mine is what the editor shows; theirs is the revision behind it.
  assert.equal(sourceText(source, ENTRY), 'mine\n');
  assert.equal(source.files.get(ENTRY), 'theirs\n');
  assert.deepEqual(source.buffers.get(ENTRY)?.conflict, {
    revisionId: 'rev_2',
    text: 'theirs\n',
  });
  // Neither side can be written until the user picks one.
  assert.equal(pendingWrite(state), null);
});

test('Keep mine then Save writes the draft against the revision that superseded it', () => {
  const conflicted = run(
    opened(),
    { type: 'edit', path: ENTRY, text: 'mine\n' },
    {
      type: 'loaded',
      designId: 'hey',
      revisionId: 'rev_2',
      files: { [ENTRY]: 'theirs\n' },
      diagnostics: [],
    },
  );
  const state = run(conflicted, { type: 'keepMine', path: ENTRY });
  assert.deepEqual(conflictPaths(openFrameSource(state)), []);
  assert.deepEqual(pendingWrite(state), {
    expectedRevisionId: 'rev_2',
    files: { [ENTRY]: 'mine\n' },
  });

  const saved = run(
    state,
    { type: 'saving', mutationId: MUTATION },
    { type: 'saved', revisionId: 'rev_3' },
  );
  const source = openFrameSource(saved);
  assert.equal(source.revisionId, 'rev_3');
  assert.equal(sourceText(source, ENTRY), 'mine\n');
  assert.deepEqual(dirtyPaths(source), []);
  assert.equal(isSaving(saved), false);
});

test('a revision that deleted a dirty file conflicts with nothing to take', () => {
  const state = run(
    opened(),
    { type: 'edit', path: ENTRY, text: 'mine\n' },
    { type: 'loaded', designId: 'hey', revisionId: 'rev_2', files: {}, diagnostics: [] },
  );
  const source = openFrameSource(state);
  assert.deepEqual(source.buffers.get(ENTRY)?.conflict, { revisionId: 'rev_2', text: null });
  // The file is still listed, because the user's text for it still exists.
  assert.deepEqual(sourcePaths(source), [ENTRY]);
});

test('text typed while a save is in flight stays dirty on the new revision', () => {
  const editing = run(opened(), { type: 'edit', path: ENTRY, text: 'first\n' });
  const state = run(
    editing,
    { type: 'saving', mutationId: MUTATION },
    { type: 'edit', path: ENTRY, text: 'first and more\n' },
    { type: 'saved', revisionId: 'rev_2' },
  );
  const source = openFrameSource(state);
  assert.equal(sourceText(source, ENTRY), 'first and more\n');
  assert.deepEqual(dirtyPaths(source), [ENTRY]);
  assert.deepEqual(pendingWrite(state), {
    expectedRevisionId: 'rev_2',
    files: { [ENTRY]: 'first and more\n' },
  });
});

test('a save settles without touching a file it never carried', () => {
  const editing = run(opened({ [ENTRY]: 'const a = 1;\n', [STYLES]: 'body {}' }), {
    type: 'edit',
    path: ENTRY,
    text: 'mine\n',
  });
  const state = run(
    editing,
    { type: 'saving', mutationId: MUTATION },
    { type: 'edit', path: STYLES, text: 'body { color: red }' },
    { type: 'saved', revisionId: 'rev_2' },
  );
  const source = openFrameSource(state);
  // The CSS was typed after the write was submitted, so the write never carried
  // it and settling that write cannot be what drops it.
  assert.equal(sourceText(source, STYLES), 'body { color: red }');
  assert.deepEqual(dirtyPaths(source), [STYLES]);
  assert.deepEqual(pendingWrite(state), {
    expectedRevisionId: 'rev_2',
    files: { [STYLES]: 'body { color: red }' },
  });
});

test('a refused save keeps the buffer and reports the runtime’s own wording', () => {
  const state = run(
    opened(),
    { type: 'edit', path: ENTRY, text: 'mine\n' },
    { type: 'saving', mutationId: MUTATION },
    { type: 'saveRefused', message: 'Another change landed first. Compare and save again.' },
  );
  assert.equal(isSaving(state), false);
  assert.equal(saveFailure(state), 'Another change landed first. Compare and save again.');
  assert.equal(saveFailure(run(state, { type: 'openSourcePanel', designId: 'other' })), null);
  assert.equal(sourceText(openFrameSource(state), ENTRY), 'mine\n');
});

test('a read for a frame the panel is not showing still reaches that frame', () => {
  const state = run(
    opened(),
    { type: 'edit', path: ENTRY, text: 'mine\n' },
    { type: 'openSourcePanel', designId: 'cards' },
    {
      type: 'loaded',
      designId: 'cards',
      revisionId: 'rev_7',
      files: { [ENTRY]: 'cards' },
      diagnostics: [],
    },
  );
  assert.equal(openFrameSource(state).revisionId, 'rev_7');
  // Switching frames never drops the other frame's unsaved work.
  assert.deepEqual(unsavedFrameIds(state), ['hey']);
  const back = run(state, { type: 'openSourcePanel', designId: 'hey' });
  assert.equal(sourceText(openFrameSource(back), ENTRY), 'mine\n');
});

test('an uncertain save keeps its identity until resolved, then newer typing is the next save', () => {
  const editing = run(opened(), { type: 'edit', path: ENTRY, text: 'mine\n' });
  const lost = run(
    editing,
    { type: 'saving', mutationId: MUTATION },
    { type: 'saveFailed', message: 'That save did not reach the runtime. Try again.' },
  );
  // The write is still held, so the retry is the same write: only a matching
  // mutation reaches the sidecar's receipt for a save whose reply was lost.
  const retried = run(lost, { type: 'saving', mutationId: 'mut_2' });
  assert.deepEqual(submittedWrite(retried), {
    mutationId: MUTATION,
    designId: 'hey',
    expectedRevisionId: 'rev_1',
    files: { [ENTRY]: 'mine\n' },
    deletedPaths: [],
  });

  // New typing cannot replace a write whose outcome is still unknown.
  const changed = run(
    lost,
    { type: 'edit', path: ENTRY, text: 'mine again\n' },
    {
      type: 'saving',
      mutationId: 'mut_3',
    },
  );
  assert.deepEqual(submittedWrite(changed), submittedWrite(retried));
  const next = run(
    changed,
    { type: 'saved', revisionId: 'rev_2' },
    { type: 'saving', mutationId: 'mut_4' },
  );
  assert.equal(submittedWrite(next)?.mutationId, 'mut_4');
  assert.deepEqual(submittedWrite(next)?.files, { [ENTRY]: 'mine again\n' });
});

test('a historical receipt preserves the observed head and edits omitted from its write', () => {
  const state = run(
    opened({ [ENTRY]: 'const a = 1;\n', [STYLES]: 'body {}' }),
    { type: 'edit', path: ENTRY, text: 'mine\n' },
    { type: 'saving', mutationId: MUTATION },
    { type: 'edit', path: ENTRY, text: 'mine and more\n' },
    { type: 'edit', path: STYLES, text: 'body { color: red }' },
    {
      type: 'loaded',
      designId: 'hey',
      revisionId: 'latest',
      files: { [ENTRY]: 'theirs\n', [STYLES]: 'body { color: blue }' },
      diagnostics: [],
    },
    { type: 'saved', revisionId: 'historical' },
  );
  const frame = openFrameSource(state);
  assert.equal(frame.revisionId, 'latest');
  assert.deepEqual(
    [...frame.files],
    [
      [ENTRY, 'theirs\n'],
      [STYLES, 'body { color: blue }'],
    ],
  );
  assert.equal(sourceText(frame, ENTRY), 'mine and more\n');
  assert.equal(sourceText(frame, STYLES), 'body { color: red }');
  assert.deepEqual(conflictPaths(frame), [ENTRY, STYLES]);
  assert.equal(frame.buffers.get(ENTRY)?.conflict?.revisionId, 'latest');
  assert.equal(frame.buffers.get(STYLES)?.conflict?.revisionId, 'latest');
  const next = run(state, { type: 'keepMine', path: ENTRY }, { type: 'keepMine', path: STYLES });
  assert.deepEqual(pendingWrite(next), {
    expectedRevisionId: 'latest',
    files: { [ENTRY]: 'mine and more\n', [STYLES]: 'body { color: red }' },
  });
});

test('head catch-up and frame selection cannot block an unresolved retry', () => {
  const lost = run(
    opened(),
    { type: 'edit', path: ENTRY, text: 'mine\n' },
    { type: 'saving', mutationId: MUTATION },
    { type: 'saveFailed', message: 'No reply' },
    {
      type: 'loaded',
      designId: 'hey',
      revisionId: 'rev_2',
      files: { [ENTRY]: 'mine\n' },
      diagnostics: [],
    },
    { type: 'openSourcePanel', designId: 'other' },
  );
  const retried = run(lost, { type: 'saving', mutationId: 'replacement-id' });
  assert.deepEqual(submittedWrite(retried), {
    mutationId: MUTATION,
    designId: 'hey',
    expectedRevisionId: 'rev_1',
    files: { [ENTRY]: 'mine\n' },
    deletedPaths: [],
  });
});
