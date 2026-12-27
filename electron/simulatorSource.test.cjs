const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { findLabel, readLabels } = require('./simulatorLabels.cjs');
const { describeSource, readCode, readTracedScreen } = require('./simulatorSource.cjs');

const RANK = { background: 0, content: 1, overlay: 2 };
const page = {
  name: 'page',
  callee: 'ZStack',
  paints: 'none',
  hasContent: true,
  box: [0, 0, 400, 800],
};

/**
 * Draws a screen: each view with its `box` and what it is `in`. The order of the
 * list is the order of the code. Views `from` one site are rows of a `ForEach`.
 */
function scene(views, { components = [], several = [], open = [], ...screen } = {}) {
  const sites = new Map();
  const nodes = [];
  const nodeOf = new Map();
  const records = [];
  const siteOf = (name) => sites.get(views.find((view) => view.name === name).from ?? name);
  for (const [index, view] of views.entries()) {
    const { name, from = name, in: around, box, opacity = 1, slot = 'content', ...known } = view;
    if (!sites.has(from))
      sites.set(from, {
        id: sites.size,
        file: '/ios/Page.swift',
        name: from,
        enclosingType: 'Page',
        callee: 'Text',
        slot,
        hasContent: false,
        paints: 'whole',
        clips: known.callee === 'ScrollView' || known.callee === 'List',
        hasZIndex: false,
        isHelper: false,
        scope: around ? `s${siteOf(around).id}` : 'member',
        order: [RANK[slot] ?? null, index],
        ...known,
      });
    const { id, isHelper } = sites.get(from);
    const parent = nodeOf.get(around) ?? 0;
    let node = nodes.find(([, held, site]) => held === parent && site === id)?.[0];
    if (!node) {
      node = nodes.length + 1;
      nodes.push([node, parent, id]);
    }
    nodeOf.set(name, node);
    if (isHelper) continue;
    const [x, y, width, height] = box;
    records.push({ node, order: index, x, y, width, height, opacity });
  }
  const code = readCode({
    sites: [...sites.values()],
    changed: {},
    components,
    several,
    open: open.map((name) => name.replace(/\w+$/, (found) => `s${sites.get(found).id}`)),
  });
  const { findAt } = readTracedScreen(code, {
    nodes,
    records,
    bars: [],
    presented: 0,
    screen: [400, 800],
    safe: [0, 0, 400, 800],
    ...screen,
  });
  return ([x, y]) => {
    const found = findAt({ x, y });
    if (!found) return undefined;
    const { isExact, view, definition } = found;
    const names = [view, definition].flatMap((at) => at?.site.name ?? []);
    return [isExact ? 'exact' : 'likely', ...names];
  };
}

const glyph = (box) => [
  { name: 'glyph', callee: 'Glyph', paints: 'none', in: 'page', box },
  {
    name: 'stack',
    callee: 'ZStack',
    paints: 'none',
    enclosingType: 'Glyph',
    in: 'glyph',
    box: [21, 21, 22, 22],
  },
  { name: 'image', callee: 'Image', enclosingType: 'Glyph', in: 'stack', box: [21, 21, 22, 22] },
];
const card = [
  page,
  {
    name: 'card',
    callee: 'VStack',
    paints: 'none',
    hasContent: true,
    in: 'page',
    box: [0, 0, 200, 100],
  },
  { name: 'title', in: 'card', box: [20, 20, 60, 20] },
  {
    name: 'fill',
    callee: 'RoundedRectangle',
    paints: 'rounded',
    slot: 'background',
    in: 'card',
    box: [0, 0, 200, 100],
  },
  {
    name: 'border',
    callee: 'RoundedRectangle',
    paints: 'edge',
    slot: 'overlay',
    in: 'card',
    box: [0, 0, 200, 100],
  },
];
const tab = [
  page,
  { name: 'highlight', paints: 'rounded', in: 'page', box: [0, 0, 60, 44] },
  {
    name: 'button',
    callee: 'Button',
    paints: 'part',
    hasContent: true,
    in: 'page',
    box: [0, 0, 60, 44],
  },
  { name: 'icon', callee: 'Image', in: 'button', box: [20, 12, 20, 20] },
];
const cell = { callee: 'HStack', paints: 'none', hasContent: true, in: 'page' };

/** Each has what is drawn, a point on it, and the view that is found there, with the one inside a component. */
const cases = {
  nested: {
    views: [
      page,
      { name: 'stack', callee: 'VStack', paints: 'none', in: 'page', box: [0, 0, 200, 200] },
      { name: 'text', in: 'stack', box: [10, 10, 50, 20] },
    ],
    at: [20, 20],
    found: ['exact', 'text'],
  },
  invisibleOnTop: {
    views: [
      page,
      { name: 'button', in: 'page', box: [0, 0, 50, 50] },
      { name: 'sidebar', in: 'page', opacity: 0, box: [0, 0, 400, 800] },
    ],
    at: [20, 20],
    found: ['exact', 'button'],
  },
  emptyContainerOnTop: {
    views: [
      page,
      { name: 'button', in: 'page', box: [0, 0, 50, 50] },
      { name: 'empty', callee: 'VStack', paints: 'none', in: 'page', box: [0, 0, 400, 800] },
    ],
    at: [20, 20],
    found: ['exact', 'button'],
  },
  scrolledUnderBar: {
    views: [
      page,
      { name: 'scroll', callee: 'ScrollView', paints: 'none', in: 'page', box: [0, 100, 400, 700] },
      { name: 'row', in: 'scroll', box: [0, 60, 400, 80] },
      { name: 'bar', in: 'page', box: [0, 0, 400, 100] },
    ],
    at: [20, 80],
    found: ['exact', 'bar'],
  },
  untracedSheet: {
    views: [page, { name: 'text', in: 'page', box: [0, 0, 50, 50] }],
    screen: { presented: 1 },
    at: [20, 20],
    found: ['likely', 'text'],
  },
  sheetOnTop: {
    views: [
      page,
      { name: 'text', in: 'page', box: [0, 0, 50, 50] },
      { name: 'sheet', slot: 'presentation', paints: 'none', in: 'page', box: [0, 0, 400, 800] },
      { name: 'title', in: 'sheet', box: [0, 0, 60, 60] },
    ],
    screen: { presented: 1 },
    at: [20, 20],
    found: ['exact', 'title'],
  },
  zIndex: {
    views: [
      page,
      { name: 'raised', hasZIndex: true, in: 'page', box: [0, 0, 50, 50] },
      { name: 'later', in: 'page', box: [0, 0, 60, 60] },
    ],
    at: [20, 20],
    found: ['likely', 'raised'],
  },
  rowsFromOneSite: {
    views: [
      page,
      { name: 'one', from: 'row', in: 'page', box: [0, 0, 50, 50] },
      { name: 'two', from: 'row', in: 'page', box: [0, 10, 50, 50] },
    ],
    at: [20, 20],
    found: ['likely', 'row'],
  },
  overlappingRows: {
    views: [
      page,
      { name: 'one', from: 'row', ...cell, box: [0, 0, 100, 50] },
      { name: 'a', in: 'one', box: [0, 0, 60, 50] },
      { name: 'two', from: 'row', ...cell, box: [0, 10, 100, 50] },
      { name: 'b', in: 'two', box: [0, 10, 60, 40] },
    ],
    at: [20, 20],
    found: ['likely', 'b'],
  },
  component: {
    views: [page, ...glyph([10, 10, 44, 44])],
    screen: { components: ['Glyph'] },
    at: [30, 30],
    found: ['exact', 'glyph', 'image'],
  },
  componentThatFillsThePage: {
    views: [page, ...glyph([0, 0, 400, 800])],
    screen: { components: ['Glyph'] },
    at: [30, 30],
    found: ['exact', 'image'],
  },
  componentOfTwoViews: {
    views: [page, ...glyph([10, 10, 44, 44])],
    screen: { components: ['Glyph'], several: ['Glyph'] },
    at: [30, 30],
    found: ['exact', 'image'],
  },
  cardPadding: { views: card, at: [150, 80], found: ['exact', 'fill'] },
  cardText: { views: card, at: [30, 30], found: ['exact', 'title'] },
  textBackground: {
    views: [
      page,
      { name: 'number', in: 'page', box: [0, 0, 70, 70] },
      { name: 'circle', slot: 'background', in: 'number', box: [0, 0, 70, 70] },
    ],
    at: [20, 20],
    found: ['exact', 'number'],
  },
  toolbarOfList: {
    views: [
      page,
      { name: 'list', callee: 'List', paints: 'none', in: 'page', box: [0, 100, 400, 700] },
      { name: 'done', slot: 'overlay', in: 'list', box: [300, 50, 60, 40] },
    ],
    at: [310, 70],
    found: ['exact', 'done'],
  },
  helperIsDrawnWhereItIsUsed: {
    views: [
      page,
      { name: 'text', in: 'page', box: [0, 0, 50, 50] },
      { name: 'header', isHelper: true, slot: 'overlay', paints: 'none', in: 'page' },
      { name: 'title', scope: 'another member', in: 'header', box: [0, 0, 60, 60] },
    ],
    at: [9, 9],
    found: ['exact', 'title'],
  },
  // A style may leave this part of the button clear, and then the highlight behind it is what is seen.
  clearPartOfButton: { views: tab, at: [8, 22], found: ['likely', 'button'] },
  imageInButton: { views: tab, at: [30, 22], found: ['exact', 'icon'] },
  valueWithoutSite: {
    views: [
      page,
      { name: 'empty', callee: 'ContentUnavailableView', in: 'page', box: [0, 0, 90, 90] },
    ],
    screen: { open: ['empty'] },
    at: [9, 9],
    found: ['likely', 'empty'],
  },
  underSomethingWithoutSite: {
    views: [page, { name: 'text', in: 'page', box: [0, 0, 90, 90] }],
    screen: { open: ['page'] },
    at: [9, 9],
    found: ['likely', 'text'],
  },
  buttonOfAStyle: {
    views: [
      page,
      { name: 'button', callee: 'Button', paints: 'none', in: 'page', box: [0, 0, 90, 40] },
      { name: 'label', enclosingType: 'Press', isStyle: true, in: 'button', box: [0, 0, 90, 40] },
    ],
    at: [9, 9],
    found: ['exact', 'button', 'label'],
  },
  cardOfAModifier: {
    views: [
      page,
      {
        name: 'content',
        callee: 'content',
        enclosingType: 'Card',
        isStyle: true,
        in: 'page',
        box: [0, 0, 90, 90],
      },
      { name: 'badge', slot: 'overlay', enclosingType: 'Card', in: 'content', box: [80, 0, 9, 9] },
      { name: 'row', callee: 'HStack', paints: 'none', in: 'content', box: [20, 20, 50, 50] },
    ],
    at: [9, 9],
    found: ['exact', 'row', 'content'],
  },
  nothingThere: { views: [{ ...page, box: [0, 0, 5, 5] }], at: [100, 100], found: undefined },
};

for (const [name, { views, screen, at, found }] of Object.entries(cases))
  test(`finds what is drawn at a point: ${name}`, () => {
    assert.deepEqual(scene(views, screen)(at), found);
  });

test('says where reused code was used', () => {
  const site = (id, callee, line, known) => {
    const at = { id, callee, line, file: '/ios/Page.swift', enclosingType: 'Page', text: callee };
    return { ...at, slot: 'content', paints: 'none', scope: 'member', order: [1, id], ...known };
  };
  const code = readCode({
    sites: [
      site(1, 'Tile', 10),
      site(2, 'Tile', 11),
      site(3, 'Text', 40, { enclosingType: 'Tile', paints: 'whole' }),
      site(4, 'Text', 41, { enclosingType: 'Tile', paints: 'whole' }),
    ],
    changed: {},
    components: ['Tile'],
    several: [],
    open: [],
  });
  const box = (node, y) => ({ node, order: node, x: 0, y, width: 90, height: 20, opacity: 1 });
  const { findAt } = readTracedScreen(code, {
    nodes: [
      [1, 0, 2],
      [2, 1, 3],
      [3, 1, 4],
    ],
    records: [{ ...box(1, 0), height: 40 }, box(2, 0), box(3, 20)],
    bars: [],
    presented: 0,
    screen: [400, 800],
    safe: [0, 0, 400, 800],
  });
  const { source } = describeSource(findAt({ x: 9, y: 30 }), code, {
    folder: '/ios',
    changedFiles: new Set(),
  });
  assert.equal(source.line, 41);
  assert.deepEqual(source.use, { file: 'Page.swift', line: 11 });
});

test('label search is never exact', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-labels-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  await fs.writeFile(path.join(folder, 'Pages.swift'), PAGES);
  const labels = await readLabels(folder);
  const elements = [
    { role: 'button', label: 'Done' },
    { role: 'text', label: 'Appearance' },
    { role: 'button', label: 'Share' },
  ];
  const [done, appearance, share] = elements.map((element) => findLabel(labels, element, elements));

  assert.deepEqual(done.source, {
    confidence: 'likely',
    file: 'Pages.swift',
    line: 4,
    text: 'Button("Done") { close() }',
    component: 'Settings',
    enclosing: [],
  });
  assert.equal(done.candidates.length, 2);
  assert.equal(appearance.source.confidence, 'likely');
  // Either one could be it.
  assert.equal(share.source, undefined);
  assert.deepEqual(
    share.candidates.map(({ line }) => line),
    [13, 14],
  );
});

const PAGES = `struct Settings: View {
    var body: some View {
        Text("Appearance")
        Button("Done") { close() }
    }
}
struct Editor: View {
    var body: some View {
        Text("Done")
        Button("Done") { save() }
    }
}
let first = Button("Share") {}
let second = Button("Share") {}
`;
