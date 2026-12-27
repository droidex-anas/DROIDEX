import assert from 'node:assert/strict';
import test from 'node:test';
import type { PreviewTree } from '../previewDocumentTree';
import type { OutlineNode, SourceOutline } from '@droidex/protocol';
import { drawnLayers } from './drawnLayers';

const row = (
  nodeId: string,
  parentId: string | null,
  kind: OutlineNode['kind'],
  name: string,
  elementId: string | null = null,
): OutlineNode => ({
  nodeId,
  parentId,
  kind,
  name,
  text: null,
  elementId,
  lock: null,
  free: true,
  contentFromProps: false,
  visibility: 'shown',
});

/** The guest's marked elements, each as `instancePath elementId`, indented two spaces a level. */
function tree(lines: string[], truncated = false): PreviewTree {
  const nodes = lines.map((line) => {
    const [instancePath, elementId] = line.trim().split(' ');
    const depth = (line.length - line.trimStart().length) / 2;
    return { elementId, instancePath, tagName: 'div', depth };
  });
  return { nodes, cap: 400, truncated };
}

const states = (layers: ReturnType<typeof drawnLayers>) =>
  Object.fromEntries(
    [...layers.drawn].map(([nodeId, drawn]) => [
      nodeId,
      drawn.state === 'drawn' ? drawn.node.instancePath : drawn.state,
    ]),
  );

// function Card({ show }) { return show ? <p>Visible</p> : null; }
const cards: SourceOutline = {
  nodes: [
    row('i1', null, 'instance', 'Card'),
    row('c1', 'i1', 'condition', 'Condition'),
    row('p1', 'c1', 'element', 'p', 'el_p'),
    row('i2', null, 'instance', 'Card'),
    row('c2', 'i2', 'condition', 'Condition'),
    row('p2', 'c2', 'element', 'p', 'el_p'),
  ],
  truncated: false,
};

test('each instance of a component goes to its own drawn element, and one that cannot be told goes nowhere', () => {
  const both = drawnLayers(cards, tree(['0/0 el_p', '0/1 el_p']));
  assert.deepEqual(states(both), { p1: '0/0', p2: '0/1' });
  assert.deepEqual(
    [...both.rowAt],
    [
      ['0/0', 'p1'],
      ['0/1', 'p2'],
    ],
  );
  // <Card show={false}/><Card show={true}/>: one paragraph drawn for two rows. Neither row may
  // pick it, as either could be the one that rendered, and the board's pick reveals neither.
  const one = drawnLayers(cards, tree(['0/0 el_p']));
  assert.deepEqual(states(one), { p1: 'ambiguous', p2: 'ambiguous' });
  assert.equal(one.rowAt.size, 0);
});
