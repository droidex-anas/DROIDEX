import test from 'node:test';
import assert from 'node:assert/strict';

import { permissionDiff } from './permissionDiff';

const raw = (diff: string, detail: string) => {
  assert.deepEqual(permissionDiff(diff, detail), { kind: 'raw', text: diff });
};

test('a single-file edit of the named file is drawn as a line preview', () => {
  const shown = permissionDiff(
    '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-const a = 1;\n+const a = 2;\n*** End Patch\n',
    '/repo/src/a.ts',
  );
  assert.ok(shown?.kind === 'parsed');
  assert.deepEqual(shown.change.ops, [
    { type: 'del', text: 'const a = 1;' },
    { type: 'add', text: 'const a = 2;' },
  ]);
  assert.equal(permissionDiff('  \n', 'src/a.ts'), null);
  assert.equal(permissionDiff(undefined, 'src/a.ts'), null);
});

test('a patch that touches more than one file is shown in full as written', () => {
  raw(
    '*** Begin Patch\n*** Update File: first.ts\n@@\n-a\n+b\n*** Update File: third.ts\n@@\n-c\n+d\n*** End Patch',
    'first.ts',
  );
  raw(
    '*** Begin Patch\n*** Update File: first.ts\n@@\n-a\n+b\n*** Delete File: second.ts\n*** End Patch',
    'first.ts',
  );
  raw(
    'diff --git a/first.ts b/first.ts\n--- a/first.ts\n+++ b/first.ts\n@@ -1 +1 @@\n-a\n+b\n' +
      'diff --git a/second.ts b/second.ts\ndeleted file mode 100644\n--- a/second.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-c\n',
    'first.ts',
  );
});

test('deletes and renames are shown as written, because the preview drops them', () => {
  raw('*** Begin Patch\n*** Delete File: old.ts\n*** End Patch', 'old.ts');
  raw(
    '*** Begin Patch\n*** Update File: old.ts\n*** Move to: new.ts\n@@\n-a\n+b\n*** End Patch',
    'old.ts',
  );
  raw(
    'diff --git a/old.ts b/new.ts\nrename from old.ts\nrename to new.ts\n--- a/old.ts\n+++ b/new.ts\n@@ -1 +1 @@\n-a\n+b',
    'new.ts',
  );
  raw('--- a/old.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-a', 'old.ts');
});

test('a patch for a file other than the one the card names is shown as written', () => {
  const patch = '--- a/src/other.ts\n+++ b/src/other.ts\n@@ -1 +1 @@\n-a\n+b';
  raw(patch, 'src/a.ts');
  raw(patch, '');
  raw(patch, '/repo/notsrc/other.ts');
  assert.equal(permissionDiff(patch, '/repo/src/other.ts')?.kind, 'parsed');
});
test('a file created, deleted or renamed by its unified-diff headers is shown as written', () => {
  raw('--- /dev/null\n+++ b/new.ts\n@@ -0,0 +1 @@\n+a', 'new.ts');
  raw('--- a/old.ts\n+++ b/new.ts\n@@ -1 +1 @@\n-a\n+b', 'new.ts');
  raw('diff --git a/old.ts b/new.ts\n@@ -1 +1 @@\n-a\n+b', 'new.ts');
  raw('*** Update File: src/a.ts\n*** Move to: src/b.ts\n-old\n+new', 'src/a.ts');
  raw(
    'diff --git a/a.ts b/a.ts\nnew file mode 100644\n--- /dev/null\n+++ b/a.ts\n@@ -0,0 +1 @@\n+a',
    'a.ts',
  );
});

test('content lines that look like headers inside a counted hunk stay content', () => {
  const shown = permissionDiff(
    '--- a/src/first.ts\n+++ b/src/first.ts\n@@ -1,2 +1,2 @@\n--- /dev/null\n+--- /dev/null\n a',
    'src/first.ts',
  );
  assert.ok(shown?.kind === 'parsed');
  assert.deepEqual(shown.change.ops, [
    { type: 'del', text: '-- /dev/null' },
    { type: 'add', text: '--- /dev/null' },
    { type: 'ctx', text: 'a' },
  ]);
  assert.equal(
    permissionDiff('--- a/src/first.ts\n+++ b/src/first.ts\n@@ -1 +1 @@\n-a\n+b', 'src/first.ts')
      ?.kind,
    'parsed',
  );
});

test('a native patch path keeps its a/ or b/ directory', () => {
  const patch = '*** Begin Patch\n*** Update File: a/example.txt\n@@\n-x\n+y\n*** End Patch';
  raw(patch, 'example.txt');
  assert.equal(permissionDiff(patch, '/repo/a/example.txt')?.kind, 'parsed');
});

test('a change to the final newline is shown as written, marker included', () => {
  raw('--- a/f.ts\n+++ b/f.ts\n@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+a\n', 'f.ts');
});

test('trailing whitespace in a change is kept exactly', () => {
  const shown = permissionDiff('--- a/f.ts\n+++ b/f.ts\n@@ -1 +1 @@\n-a\n+a  \n', 'f.ts');
  assert.ok(shown?.kind === 'parsed');
  assert.deepEqual(shown.change.ops, [
    { type: 'del', text: 'a' },
    { type: 'add', text: 'a  ' },
  ]);
  raw('*** Update File: f.ts\n@@\n-a\n+a \n*** Delete File: g.ts\n', 'f.ts');
});
