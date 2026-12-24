import assert from 'node:assert/strict';
import test from 'node:test';
import { chipRemovedByBackspace, type ComposerChips } from './composerChips';

const chips = (overrides: Partial<ComposerChips> = {}): ComposerChips => ({
  pastedTextIds: [],
  pastedImageIds: [],
  pastedFileIds: [],
  imagePaths: [],
  documentPaths: [],
  ...overrides,
});

test('backspace takes the pasted text beside the words before the attachments above it', () => {
  assert.deepEqual(
    chipRemovedByBackspace(
      chips({ pastedTextIds: ['paste-1', 'paste-2'], documentPaths: ['/repo/notes.md'] }),
    ),
    { chip: 'pastedText', id: 'paste-2' },
  );
});

// The attachment row unwinds from its right edge: files, then images, then
// what was pasted.
test('backspace unwinds the attachment row from its right edge', () => {
  const staged = chips({
    pastedImageIds: ['img-1'],
    pastedFileIds: ['file-1'],
    imagePaths: ['/tmp/shot.png'],
    documentPaths: ['/repo/notes.md'],
  });
  assert.deepEqual(chipRemovedByBackspace(staged), { chip: 'attachment', path: '/repo/notes.md' });
  assert.deepEqual(chipRemovedByBackspace({ ...staged, documentPaths: [] }), {
    chip: 'attachment',
    path: '/tmp/shot.png',
  });
  assert.deepEqual(chipRemovedByBackspace({ ...staged, documentPaths: [], imagePaths: [] }), {
    chip: 'pastedFile',
    id: 'file-1',
  });
  assert.deepEqual(
    chipRemovedByBackspace({ ...staged, documentPaths: [], imagePaths: [], pastedFileIds: [] }),
    { chip: 'pastedImage', id: 'img-1' },
  );
});

test('within a group the most recent chip goes first, and an empty composer removes nothing', () => {
  assert.deepEqual(chipRemovedByBackspace(chips({ documentPaths: ['/a.md', '/b.md', '/c.md'] })), {
    chip: 'attachment',
    path: '/c.md',
  });

  assert.equal(chipRemovedByBackspace(chips()), null);
});
