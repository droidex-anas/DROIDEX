import assert from 'node:assert/strict';
import test from 'node:test';
import type { CanvasFrame, OutlineNode, SourceOutline } from '@droidex/protocol';
import { dropLine, stepPlace } from './layerMoves';
import { layerEntries, type LayerEntry } from './layerRows';

const node = (
  nodeId: string,
  parentId: string | null,
  name: string,
  row: Partial<OutlineNode> = {},
): OutlineNode => ({
  nodeId,
  parentId,
  kind: 'element',
  name,
  text: null,
  elementId: `el_${nodeId}`,
  lock: null,
  free: true,
  contentFromProps: false,
  visibility: 'shown',
  ...row,
});

// main > (h1, section > (p, img), ul > Repeat > li, aside written inside an expression)
const outline: SourceOutline = {
  nodes: [
    node('main', null, 'main', { free: false }),
    node('h1', 'main', 'h1'),
    node('section', 'main', 'section'),
    node('p', 'section', 'p'),
    node('img', 'section', 'img'),
    node('ul', 'main', 'ul'),
    node('repeat', 'ul', 'Repeat', { kind: 'repeat', elementId: null }),
    node('li', 'repeat', 'li', { lock: 'repeated' }),
    node('aside', 'main', 'aside', { free: false }),
  ],
  truncated: false,
};

function rowsOf(build: CanvasFrame['build'], shown = outline): LayerEntry[] {
  const frame: CanvasFrame = {
    designId: 'a',
    name: 'Design A',
    rect: { x: 0, y: 0, width: 400, height: 300 },
    layoutVersion: 1,
    manifestVersion: 1,
    revisionId: 'rev_01',
    designSystem: { id: 'droidex', version: 1, mode: 'dark' },
    variantOf: null,
    seededRevisionId: null,
    hidden: false,
    build,
  };
  const layers = { outline: shown, drawn: null, reading: false };
  return layerEntries([frame], () => layers, new Set(['a']), new Set());
}

const ready = {
  status: 'ready' as const,
  generation: 1,
  revisionId: 'rev_01',
  artifactId: 'a'.repeat(64),
  elements: [],
  outline,
  diagnostics: [],
};
const rows = rowsOf(ready);
const at = (nodeId: string) => rows.findIndex((row) => row.key === `a#${nodeId}`);

test('rows left from an earlier build move nothing while the frame rebuilds', () => {
  // Rows from the build before the one under way name a revision the frame has left.
  const rebuilding = rowsOf({ status: 'building', generation: 2, revisionId: 'rev_02' });
  assert.deepEqual(dropLine(rebuilding, at('h1'), at('ul'), 3).drop, {
    state: 'refused',
    reason: 'Wait until this frame has built.',
  });
  assert.equal(stepPlace(rebuilding, at('h1'), 'down'), null);
});
