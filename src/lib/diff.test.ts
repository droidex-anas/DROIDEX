import test from 'node:test';
import assert from 'node:assert';
import { extractFileChange } from './diff';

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
