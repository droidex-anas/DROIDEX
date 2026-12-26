import assert from 'node:assert/strict';
import test from 'node:test';
import { splitPrPatch } from './prPatch';

test('metadata-only sections are listed with the status their mode lines report', () => {
  const files = splitPrPatch(
    [
      'diff --git a/run.sh b/run.sh',
      'old mode 100644',
      'new mode 100755',
      'diff --git a/docs/a b/example.txt b/docs/a b/example.txt',
      'old mode 100644',
      'new mode 100755',
      'diff --git a/src/empty.ts b/src/empty.ts',
      'new file mode 100644',
      'index 0000000..e69de29',
      'diff --git a/added.png b/added.png',
      'new file mode 100644',
      'index 0000000..1234567',
      'Binary files /dev/null and b/added.png differ',
      'diff --git a/gone.png b/gone.png',
      'deleted file mode 100644',
      'index 1234567..0000000',
      'Binary files a/gone.png and /dev/null differ',
      'diff --git a/old.ts b/new.ts',
      'similarity index 100%',
      'rename from old.ts',
      'rename to new.ts',
    ].join('\n'),
  );
  assert.deepEqual(
    files.map((entry) => [entry.file.path, entry.file.status]),
    [
      ['run.sh', 'modified'],
      ['docs/a b/example.txt', 'modified'],
      ['src/empty.ts', 'added'],
      ['added.png', 'added'],
      ['gone.png', 'deleted'],
      ['new.ts', 'renamed'],
    ],
  );
});
