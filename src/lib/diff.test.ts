import test from 'node:test';
import assert from 'node:assert';
import { extractFileChange } from './diff';
import { parseUnifiedDiff } from './unifiedDiff';

test('extraction is cached per tool-args object and the computed diff is memoized', () => {
  const args = { file_path: 'a.ts', old_string: 'x\ny', new_string: 'x\nz' };
  const first = extractFileChange('Edit', args);
  // The feed scans every edit several times per projection and re-projects on
  // every update; the same args object must cost nothing after the first scan.
  assert.equal(extractFileChange('Edit', args), first);
  // Repeated reads share the one computed ops array instead of re-diffing.
  const ops = first?.ops;
  assert.equal(first?.ops, ops);
  // A new args object (a streaming snapshot replaces them) is a new extraction.
  const snapshot = extractFileChange('Edit', { ...args });
  assert.notEqual(snapshot, first);
  assert.deepEqual(snapshot?.ops, first?.ops);
});

test('CRLF line endings add no rows and never reach the text', () => {
  const edit = { old_string: 'a\r\nb\r\n', new_string: 'a\nc\n' };
  const change = extractFileChange('Edit', edit);
  assert.deepEqual([change?.added, change?.removed], [1, 1]);
  assert.deepEqual(
    change?.ops.map(({ type, text }) => `${type} ${text}`),
    ['ctx a', 'del b', 'add c', 'ctx '],
  );
  assert.equal(extractFileChange('Edit', { old_string: 'a\r\n', new_string: 'a\n' }), null);

  const patch = '--- a/x.ts\r\n+++ b/x.ts\r\n@@ -1,2 +1,2 @@\r\n a\r\n-b\r\n+c\r\n';
  const patched = extractFileChange('Patch', { patch });
  assert.equal(patched?.path, 'x.ts');
  const rows = ['ctx a', 'del b', 'add c'];
  assert.deepEqual(
    patched?.ops.map(({ type, text }) => `${type} ${text}`),
    rows,
  );
  assert.deepEqual(
    parseUnifiedDiff(patch).hunks[0].lines.map(({ type, text }) => `${type} ${text}`),
    rows,
  );
});
