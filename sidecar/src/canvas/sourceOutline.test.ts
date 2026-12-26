import assert from 'node:assert/strict';
import test from 'node:test';
import { isBuild } from '@droidex/protocol/wire';
import { sourceOutlineSchema } from './schema.js';
import { instrumentSource } from './sourceElements.js';
import { OUTLINE_BUDGET } from './sourceOutline.js';

test('a small source that would expand past the budget stops with a partial outline marked truncated', () => {
  // Every level renders the next twice, so 15 KB of source opens 2,048 instances of a long name.
  const name = `Long${'A'.repeat(5000)}`;
  const doubling = Array.from({ length: 11 }, (_, index) => {
    const child = index === 10 ? name : `C${String(index + 1)}`;
    return `function C${String(index)}() { return <><${child} /><${child} /></>; }`;
  });
  // Every helper has two returns, each calling the next.
  const helpers = Array.from(
    { length: 16 },
    (_, index) =>
      `function f${String(index)}() { if (Math.random()) return f${String(index + 1)}(); return f${String(index + 1)}(); }`,
  );
  const designs = [
    `function ${name}() { return <span />; }\n${doubling.join('\n')}\nexport default () => <C0 />;`,
    `${helpers.join('\n')}\nfunction f16() { return <span />; }\nexport default () => f0();`,
  ];
  for (const main of designs) {
    const { outline } = instrumentSource({ 'main.tsx': main }, 'r1');
    assert.equal(outline.truncated, true);
    assert.ok(Buffer.byteLength(JSON.stringify(outline)) <= OUTLINE_BUDGET.bytes);
    assert.ok(outline.nodes.every((node) => Array.from(node.name).length <= 64));
    assert.equal(sourceOutlineSchema.safeParse(outline).success, true);
  }
});

test('both validators take an outline only as a tree of bounded one-line rows', () => {
  const root = {
    nodeId: '0123456789abcdef',
    parentId: null,
    kind: 'instance',
    name: 'Card',
    text: null,
    elementId: null,
    lock: null,
    free: false,
    contentFromProps: false,
    visibility: 'shown',
  };
  const child = { ...root, nodeId: 'fedcba9876543210', parentId: root.nodeId };
  const accepts = (nodes: unknown[]) => {
    const outline = { nodes, truncated: false };
    const sidecar = sourceOutlineSchema.safeParse(outline).success;
    const build = {
      status: 'ready',
      revisionId: 'r1',
      artifactId: 'a1',
      elements: [],
      diagnostics: [],
    };
    assert.equal(isBuild({ ...build, outline, generation: 1 }), sidecar, JSON.stringify(nodes));
    return sidecar;
  };
  assert.equal(accepts([root, child]), true);
  assert.equal(accepts([{ ...root, name: '😀'.repeat(64) }]), true);
  for (const nodes of [
    [root, root],
    [child, root],
    [{ ...root, parentId: root.nodeId }],
    [{ ...root, elementId: 'el_1' }],
    [{ ...root, visibility: 'hidden' }],
    [{ ...root, kind: 'element' }],
    [{ ...root, text: 'Not an element' }],
    [{ ...root, name: '😀'.repeat(65) }],
    [{ ...root, name: 'Two\nlines' }],
  ])
    assert.equal(accepts(nodes), false);
});
