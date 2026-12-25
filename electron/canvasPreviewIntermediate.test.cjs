// A design's frame can post anything, so the intermediate rebuilds or refuses
// each message: a shape answer, for one, reaches the board only as path data, a
// finite matrix and a box, and a select previews only the board's own path data.
// sidecar/src/canvas/pathData.test.ts holds the path data rule itself.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { canvasPreviewDocument } = require('./canvasPreview.cjs');

test('the intermediate measures its message cap in bytes', () => {
  const { preview, reply } = runIntermediate();

  // 1,100 astral characters are about 2,200 UTF-16 code units but 4,400 bytes.
  // A code-unit cap would accept this diagnostics event; the byte cap drops it.
  reply({
    event: 'diagnostics',
    diagnostics: [{ code: 'preview_error', message: '😀'.repeat(1_100) }],
  });

  assert.deepEqual(JSON.parse(preview.drain()), {
    nonce: 'a'.repeat(32),
    designId: 'dsg_01',
    revisionId: 'rev_01',
    generation: 1,
    events: [],
    dropped: 1,
  });
});

/**
 * The intermediate's own script, run against a stand-in for its document: what
 * it posts to the generated frame, and `reply` for the frame's messages back.
 */
function runIntermediate() {
  const document = canvasPreviewDocument();
  const script = document.slice(
    document.lastIndexOf('<script>') + 8,
    document.lastIndexOf('</script>'),
  );
  const posted = [];
  const contentWindow = { postMessage: (message) => posted.push(message) };
  let receive = null;
  const context = vm.createContext({
    document: { querySelector: () => ({ contentWindow }) },
    addEventListener: (type, listener) => {
      if (type === 'message') receive = listener;
    },
    TextEncoder,
    // No answer deadline fires here; the test settles every question itself.
    setTimeout: () => 0,
    clearTimeout: () => undefined,
  });
  vm.runInContext(script, context);
  const preview = context.__droidexCanvasPreview;
  const nonce = 'a'.repeat(32);
  assert.equal(
    preview.start({ nonce, html: '', designId: 'dsg_01', revisionId: 'rev_01', generation: 1 }),
    'started',
  );
  return {
    preview,
    posted,
    reply: (data) =>
      receive({ source: contentWindow, data: Object.assign({ canvasPreview: nonce }, data) }),
  };
}

test('the intermediate refuses a locate that names too many, empty or overlong elements', () => {
  const { preview, posted } = runIntermediate();
  const ids = (count) => Array.from({ length: count }, (_, index) => `el_${index}`);

  for (const request of [
    { elementIds: ids(9) },
    { elementIds: [''] },
    { elementIds: ['e'.repeat(129)] },
    { elementIds: 'el_1' },
    null,
  ])
    assert.equal(preview.locate(request), 'invalid_request');
  assert.deepEqual(posted, []);
  preview.locate({ elementIds: ids(8) });
  assert.equal(posted.length, 1);
});

test("a locate is answered only by its own reply, never a probe's that echoes its sequence", async () => {
  const { preview, posted, reply } = runIntermediate();
  const rect = { x: 1, y: 2, width: 30, height: 40 };
  const probed = preview.probe({ at: { x: 5, y: 5 } });
  const located = preview.locate({ elementIds: ['el_1'] });
  const settled = [];
  void probed.then(() => settled.push('probe'));
  void located.then(() => settled.push('locate'));
  assert.deepEqual(
    posted.map(({ command, sequence }) => [command, sequence]),
    [
      ['probe', 1],
      ['locate', 2],
    ],
  );

  reply({ event: 'probe', sequence: 2, element: { elementId: 'el_1', rect } });
  reply({ event: 'locate', sequence: 1, rects: [rect] });
  await new Promise(setImmediate);
  assert.deepEqual(settled, []);

  reply({ event: 'locate', sequence: 2, rects: [rect] });
  assert.deepEqual(JSON.parse(await located), [rect]);
});

test('a probe answer keeps its path whole, and one without a path answers nothing', async () => {
  const { preview, posted, reply } = runIntermediate();
  const rect = { x: 1, y: 2, width: 30, height: 40 };
  const answer = (element) => {
    const asked = preview.probe({ at: { x: 5, y: 5 } });
    reply({ event: 'probe', sequence: posted.at(-1).sequence, element });
    return asked.then(JSON.parse);
  };
  // A path is an identity, so one past the text cap is kept whole.
  const instancePath = '0/'.repeat(300) + '0';
  assert.deepEqual(await answer({ elementId: 'el_1', instancePath, rect }), {
    elementId: 'el_1',
    instancePath,
    rect,
    text: null,
  });
  assert.equal(await answer({ elementId: 'el_1', rect }), null);
});

test('a vector answer has its own cap and carries only markup or a known refusal', async () => {
  const { preview, posted, reply } = runIntermediate();
  const answer = (data) => {
    const asked = preview.vector();
    reply({ event: 'vector', sequence: posted.at(-1).sequence, ...data });
    return asked.then(JSON.parse);
  };
  const svg = `<svg>${'x'.repeat(8_000)}</svg>`;
  assert.deepEqual(await answer({ svg }), { svg });
  assert.deepEqual(await answer({ refused: 'not_vector', svg: 42 }), { refused: 'not_vector' });
  assert.equal(await answer({ refused: 'anything' }), null);
});

test('a pick or hover by path is passed on only for an element id and a path of child indices', () => {
  const { preview, posted } = runIntermediate();
  const properties = ['color'];
  for (const named of [
    { elementId: '', instancePath: '0/1' },
    { elementId: 'el_1', instancePath: '0/../1' },
    { elementId: 'el_1', instancePath: 4 },
  ]) {
    assert.equal(preview.pick({ ...named, properties, sequence: 1 }), 'invalid_request');
    assert.equal(preview.hover(named), 'invalid_request');
  }
  assert.deepEqual(posted, []);
  preview.pick({ elementId: 'el_1', instancePath: '0/1', properties, sequence: 2 });
  void preview.hover({ elementId: 'el_1', instancePath: '0/1', x: 4, y: 4 });
  assert.deepEqual(
    posted.map(({ command, elementId, instancePath, x }) => [command, elementId, instancePath, x]),
    [
      ['pick', 'el_1', '0/1', undefined],
      ['hover', 'el_1', '0/1', undefined],
    ],
  );
});

test('a tree answer has its own cap, and each node is rebuilt or the answer refused', async () => {
  const { preview, posted, reply } = runIntermediate();
  const answer = (data, from = 0) => {
    const asked = preview.tree({ from });
    assert.equal(posted.at(-1).from, from);
    reply({ event: 'tree', sequence: posted.at(-1).sequence, from, ...data });
    return asked.then(JSON.parse);
  };
  const node = { elementId: 'el_1', instancePath: '0/0', tagName: 'main', depth: 0 };
  // Far over the 4096 bytes any other event may measure.
  const nodes = Array.from({ length: 400 }, () => node);
  assert.deepEqual(await answer({ nodes, cap: 400, truncated: true }), {
    nodes,
    from: 0,
    cap: 400,
    truncated: true,
  });
  assert.deepEqual(
    await answer({ nodes: [{ ...node, style: 'x' }], cap: 400, truncated: false }, 400),
    { nodes: [node], from: 400, cap: 400, truncated: false },
  );
  for (const refused of [
    { nodes: [...nodes, node], cap: 400, truncated: true },
    { nodes: [{ ...node, instancePath: '0/x' }], cap: 400, truncated: false },
    { nodes: [{ ...node, depth: -1 }], cap: 400, truncated: false },
    { nodes: [node], cap: 400 },
    // The cap is the reporter's to name, never the intermediate's to fill in.
    { nodes: [node], truncated: false },
    { nodes: [node], cap: 10, truncated: false },
    // A page from somewhere else than asked.
    { nodes: [node], from: 3, cap: 400, truncated: false },
  ])
    assert.equal(await answer(refused), null);
  for (const from of [undefined, -1, 1.5, '0'])
    assert.equal(preview.tree({ from }), 'invalid_request');
});

test('a shape answer carries only source path data, a finite matrix and a box, or a known refusal', async () => {
  const { preview, posted, reply } = runIntermediate();
  const node = { elementId: 'el_1', instancePath: '0/0' };
  const answer = (shape) => {
    const asked = preview.shape(node);
    assert.equal(posted.at(-1).command, 'shape');
    reply({ event: 'shape', sequence: posted.at(-1).sequence, shape });
    return asked.then(JSON.parse);
  };
  const rect = { x: 8, y: 8, width: 20, height: 20 };
  // Any SVG whitespace a source wraps its data with reaches the board as it was written.
  const drawn = { d: 'M0 0\n\t L10,\r\n\f10 Z', matrix: [2, 0, 0, 2, 8, 8], rect };
  assert.deepEqual(await answer({ ...drawn, style: 'x' }), drawn);
  // Every newline doubles under JSON, past the 4096 bytes other events may measure.
  const wrapped = { ...drawn, d: 'M0 0' + '\n'.repeat(16 * 1024 - 4) };
  assert.deepEqual(await answer(wrapped), wrapped);
  assert.deepEqual(await answer({ refused: 'not_drawn', d: 'x' }), { refused: 'not_drawn' });
  // The source's own data, when it is not path data, is a refusal the board can name.
  for (const d of ['M', 'Ee', 'M0 0L', 'M0 0L1e39 1', 'M0 0 url(#x)'])
    assert.deepEqual(await answer({ ...drawn, d }), { refused: 'unreadable' }, d);
  for (const shape of [
    { refused: 'anything' },
    { ...drawn, d: 'M0 0' + ' '.repeat(16 * 1024 - 3) },
    { ...drawn, matrix: [2, 0, 0, 2, 8] },
    { ...drawn, matrix: [2, 0, 0, 2, 8, null] },
    { ...drawn, rect: null },
  ])
    assert.equal(await answer(shape), null, JSON.stringify(shape).slice(0, 60));
  assert.equal(preview.shape({ elementId: 'el_1', instancePath: '0/../1' }), 'invalid_request');
});

test("a select previews a path's d only as path data with spaces and commas", () => {
  const { preview, posted } = runIntermediate();
  const target = { elementId: 'el_1', instancePath: '0/0', styles: {}, text: null };
  const select = (d, sequence) =>
    preview.select({ target: { ...target, d }, properties: [], sequence });

  for (const d of [
    'M0 0\nL1 1',
    'M0 0 url(#x)',
    'M0 0L',
    'Ee',
    'M' + '0'.repeat(16 * 1024),
    42,
    null,
  ])
    assert.equal(select(d, 1), 'invalid_request', String(d).slice(0, 20));
  assert.deepEqual(posted, []);
  select('M0 0 L1,1 Z', 2);
  select(undefined, 3);
  assert.deepEqual(
    posted.map(({ target }) => target.d),
    ['M0 0 L1,1 Z', null],
  );
});
