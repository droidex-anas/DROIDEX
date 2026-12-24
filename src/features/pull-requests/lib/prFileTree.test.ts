import assert from 'node:assert/strict';
import test from 'node:test';

import type { DiffFile } from '../../../types/vcs';
import { flattenPrFileTree, prFileTreeNodes } from './prFileTree';

function file(path: string): DiffFile {
  return { path, status: 'modified', additions: 1, deletions: 0, binary: false };
}

const files = [
  file('src/index.ts'),
  file('README.md'),
  file('src/app/util.ts'),
  file('src/app/main.ts'),
];

test('flattenPrFileTree walks depth-first and skips collapsed descendants', () => {
  const nodes = prFileTreeNodes(files);
  const rows = flattenPrFileTree(nodes, new Set());
  assert.deepEqual(
    rows.map((row) => [row.kind, row.relative, row.depth]),
    [
      ['directory', 'src', 0],
      ['directory', 'src/app', 1],
      ['file', 'src/app/main.ts', 2],
      ['file', 'src/app/util.ts', 2],
      ['file', 'src/index.ts', 1],
      ['file', 'README.md', 0],
    ],
  );
  assert.equal(new Set(rows.map((row) => row.key)).size, rows.length);

  assert.deepEqual(
    flattenPrFileTree(nodes, new Set(['src'])).map((row) => row.relative),
    ['src', 'README.md'],
  );
  assert.deepEqual(
    flattenPrFileTree(nodes, new Set(['src/app'])).map((row) => row.relative),
    ['src', 'src/app', 'src/index.ts', 'README.md'],
  );
});
