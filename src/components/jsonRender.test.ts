import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JsonRender } from './JsonRender';
import { splitJsonRender, hasJsonRender } from './jsonRenderSegments';
import { resolveColor, statusColor } from './jsonRenderValues';

test('closed json-render blocks interleave with prose; an unclosed one and a bare mention do not', () => {
  assert.equal(hasJsonRender('x <json-render>{}</json-render>'), true);
  assert.equal(hasJsonRender('no tags here'), false);
  assert.equal(hasJsonRender('Use <json-render> tags in prose.'), false);

  const segs = splitJsonRender('before <json-render>{"a":1}</json-render> after');
  assert.deepEqual(
    segs.map((segment) => segment.type),
    ['markdown', 'json-render', 'markdown'],
  );
  assert.deepEqual(segs[1], { type: 'json-render', value: '{"a":1}' });

  // A still-streaming block stays hidden.
  assert.deepEqual(splitJsonRender('done\n<json-render>{"partial": '), [
    { type: 'markdown', value: 'done\n' },
  ]);

  // Prose that merely mentions the tag, before or after a block, is kept.
  const mention = 'Use <json-render> tags to render rich UI in the terminal.';
  assert.deepEqual(splitJsonRender(mention), [{ type: 'markdown', value: mention }]);
  assert.deepEqual(splitJsonRender('Use <json-render> tags.\n<json-render>{"a":1}</json-render>'), [
    { type: 'markdown', value: 'Use <json-render> tags.\n' },
    { type: 'json-render', value: '{"a":1}' },
  ]);

  assert.deepEqual(
    splitJsonRender(
      '<json-render>{"a":1}</json-render>\nEmit a <json-render> block to draw charts.',
    ),
    [
      { type: 'json-render', value: '{"a":1}' },
      { type: 'markdown', value: '\nEmit a <json-render> block to draw charts.' },
    ],
  );
});

test('resolveColor maps themed names, accepts safe literals, and rejects CSS function injection', () => {
  assert.equal(resolveColor('green'), 'var(--success)');
  assert.equal(resolveColor('#ff8800'), '#ff8800');
  assert.equal(resolveColor('rgb(10, 20, 30)'), 'rgb(10, 20, 30)');
  assert.equal(resolveColor('red'), 'var(--danger)');
  assert.equal(resolveColor('teal'), 'teal');

  assert.equal(resolveColor('url(https://evil.example/x.png)'), undefined);
  assert.equal(resolveColor('var(--secret)'), undefined);
  assert.equal(resolveColor('red;background:url(http://x)'), undefined);
  assert.equal(resolveColor(123), undefined);
});

test('render budget caps an exponential shared-child DAG and leaves small specs whole', () => {
  // Each level points twice at the next distinct id: a -> [b,b], b -> [c,c]...
  // `seen` only blocks per-path cycles, so without a global budget this fans out
  // to ~2^40 nodes and freezes. Rendering must finish with bounded markup.
  const levels = 40;
  const elements: Record<string, unknown> = {};
  for (let i = 0; i < levels; i++) {
    const next = `n${i + 1}`;
    elements[`n${i}`] = { type: 'Box', children: [next, next] };
  }
  elements[`n${levels}`] = { type: 'Text', props: { text: 'leaf' } };
  const source = JSON.stringify({ root: 'n0', elements });
  const markup = renderToStaticMarkup(createElement(JsonRender, { source }));
  assert.ok(markup.length < 150_000, `bounded render produced ${markup.length} bytes`);

  // Small specs stay fully expanded.
  const small = JSON.stringify({
    root: 'r',
    elements: {
      r: { type: 'Box', children: ['a', 'b'] },
      a: { type: 'Text', props: { text: 'small-a' } },
      b: { type: 'Text', props: { text: 'small-b' } },
    },
  });
  const smallMarkup = renderToStaticMarkup(createElement(JsonRender, { source: small }));
  assert.match(smallMarkup, /small-a/);
  assert.match(smallMarkup, /small-b/);
});

test('statusColor resolves real statuses and falls back for prototype keys', () => {
  assert.equal(statusColor('success'), 'var(--success)');
  assert.equal(statusColor('error'), 'var(--danger)');
  // A model-supplied prototype key must not resolve through Object.prototype to
  // a truthy value; it falls back to the neutral muted tone.
  for (const key of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    assert.equal(statusColor(key), 'var(--text-muted)');
  }
});

test('a non-string root renders the unparseable spec fallback', () => {
  const source = JSON.stringify({
    root: 1,
    elements: [null, { type: 'Card', title: 'Numeric root', children: ['1'] }],
  });
  const markup = renderToStaticMarkup(createElement(JsonRender, { source }));

  assert.match(markup, /Render spec \(unparseable\)/);
});

test('huge Sparkline and BarChart data arrays render without blowing the call stack', () => {
  // Before the collection cap, SparklineEl's `Math.min(...data)` spread on a
  // 200k-element array threw RangeError and froze the chat. The cap must keep
  // the spec renderable.
  const charts = {
    Sparkline: Array.from({ length: 200_000 }, (_, i) => i % 50),
    BarChart: Array.from({ length: 200_000 }, (_, i) => ({ label: `l${i}`, value: i % 50 })),
  };
  for (const [type, data] of Object.entries(charts)) {
    const source = JSON.stringify({ root: 'r', elements: { r: { type, props: { data } } } });
    assert.doesNotThrow(() => renderToStaticMarkup(createElement(JsonRender, { source })), type);
  }
});
