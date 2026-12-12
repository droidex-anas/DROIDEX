const assert = require('node:assert/strict');
const test = require('node:test');
const { parseFigmaLink, readFigmaFrame } = require('./figmaImport.cjs');

const PNG = Buffer.from('89504e470d0a1a0a0000', 'hex');
const at = (x, y, width, height) => ({ x, y, width, height });
const solid = (r, g, b, a = 1) => ({ type: 'SOLID', color: { r, g, b, a } });

const CARD = {
  id: '1:2',
  type: 'FRAME',
  name: 'Card',
  absoluteBoundingBox: at(100, 100, 320, 200),
  layoutMode: 'VERTICAL',
  itemSpacing: 8,
  paddingTop: 16,
  paddingRight: 16,
  paddingBottom: 16,
  paddingLeft: 16,
  primaryAxisAlignItems: 'SPACE_BETWEEN',
  counterAxisAlignItems: 'CENTER',
  fills: [solid(1, 1, 1), { type: 'IMAGE', imageRef: 'ref1', scaleMode: 'FIT' }],
  strokes: [solid(0, 0, 0, 0.5)],
  strokeWeight: 1,
  strokeAlign: 'INSIDE',
  cornerRadius: 12,
  effects: [
    {
      type: 'DROP_SHADOW',
      color: { r: 0, g: 0, b: 0, a: 0.25 },
      offset: { x: 0, y: 4 },
      radius: 8,
    },
  ],
  clipsContent: true,
  children: [
    {
      id: '1:3',
      type: 'TEXT',
      name: 'Title',
      absoluteBoundingBox: at(116, 116, 120, 24),
      layoutSizingHorizontal: 'FILL',
      layoutSizingVertical: 'HUG',
      characters: 'Mug',
      fills: [solid(0.0667, 0.0667, 0.0667)],
      style: {
        fontFamily: 'Inter',
        fontWeight: 700,
        fontSize: 18,
        lineHeightPx: 24,
        letterSpacing: 0,
        textAlignHorizontal: 'CENTER',
        textCase: 'UPPER',
      },
    },
    {
      id: '1:4',
      type: 'INSTANCE',
      name: 'Icon / cart',
      absoluteBoundingBox: at(116, 150, 24, 24),
      children: [{ id: '1:5', type: 'VECTOR', absoluteBoundingBox: at(118, 152, 20, 20) }],
    },
    { id: '1:6', type: 'RECTANGLE', visible: false, absoluteBoundingBox: at(0, 0, 1, 1) },
  ],
};

function figmaApi(document) {
  const calls = [];
  const imported = [];
  const fetch = async (url, init) => {
    calls.push({ url, token: init.headers?.['X-Figma-Token'] });
    const json = (body) => ({ ok: true, status: 200, json: async () => body });
    const bytes = (body) => new Response(body);
    if (url.includes('/nodes?'))
      return json({ nodes: { [url.split('ids=')[1].replace('%3A', ':')]: { document } } });
    if (url.includes('/images/')) return json({ images: { '1:4': 'https://s3/icon.svg' } });
    if (url.endsWith('/images')) return json({ meta: { images: { ref1: 'https://s3/photo' } } });
    if (url === 'https://s3/icon.svg') return bytes(Buffer.from('<svg/>'));
    if (url === 'https://s3/photo') return bytes(PNG);
    throw new Error(`unexpected ${url}`);
  };
  const importImage = async (name, data) => {
    imported.push(name);
    return { assetId: (name.endsWith('.svg') ? 'a' : 'b').repeat(64), width: 1, height: 1, data };
  };
  return { fetch, importImage, calls, imported };
}

test('a Figma link names its file, branch and node, and anything else is no link', () => {
  assert.deepEqual(parseFigmaLink('https://www.figma.com/design/AbC/Shop?node-id=12-34&t=x'), {
    fileKey: 'AbC',
    nodeId: '12:34',
    link: 'https://www.figma.com/design/AbC/Shop?node-id=12-34&t=x',
  });
  assert.equal(
    parseFigmaLink('https://figma.com/design/AbC/branch/Br4/Shop?node-id=1-2').fileKey,
    'Br4',
  );
  assert.equal(parseFigmaLink('https://www.figma.com/design/AbC/Shop').nodeId, null);
  assert.equal(parseFigmaLink('http://www.figma.com/design/AbC/Shop?node-id=1-2'), null);
  assert.equal(parseFigmaLink('https://figma.com.evil.test/design/AbC?node-id=1-2'), null);
  assert.equal(parseFigmaLink('not a link'), null);
});

test('a frame is reduced to layout, colour and text, with icons and photos imported as images', async () => {
  const api = figmaApi(CARD);
  const { root } = await readFigmaFrame({
    token: 'figd_x',
    link: 'https://www.figma.com/design/AbC/Shop?node-id=1-2',
    ...api,
  });
  assert.ok(api.calls.slice(0, 1).every((call) => call.token === 'figd_x'));
  assert.deepEqual(api.imported, ['figma.svg', 'figma.png']);
  assert.deepEqual(root.layout, {
    direction: 'column',
    gap: 0,
    padding: [16, 16, 16, 16],
    justify: 'between',
    align: 'center',
    wrap: false,
  });
  assert.deepEqual(root.fills, [
    { kind: 'solid', color: '#ffffff' },
    { kind: 'image', assetId: 'b'.repeat(64), fit: 'contain', opacity: 1 },
  ]);
  assert.deepEqual(root.stroke, { color: '#00000080', weight: 1, align: 'inside' });
  assert.deepEqual(root.radius, [12, 12, 12, 12]);
  assert.deepEqual(root.shadows, [
    { inset: false, x: 0, y: 4, blur: 8, spread: 0, color: '#00000040' },
  ]);
  const [title, icon, ...rest] = root.children;
  assert.deepEqual(rest, []);
  assert.equal(title.kind, 'text');
  assert.deepEqual([title.x, title.y, title.sizing], [16, 16, { width: 'fill', height: 'hug' }]);
  assert.deepEqual(
    [title.characters, title.color, title.fontWeight, title.align, title.textCase],
    ['Mug', '#111111', 700, 'center', 'upper'],
  );
  assert.deepEqual([icon.kind, icon.assetId, icon.width], ['picture', 'a'.repeat(64), 24]);
});

test('a page link reads its one frame; a token is needed and a node must be named', async () => {
  const page = { id: '0:1', type: 'CANVAS', children: [CARD] };
  const { root } = await readFigmaFrame({
    token: 't',
    link: 'https://www.figma.com/design/AbC/Shop?node-id=0-1',
    ...figmaApi(page),
  });
  assert.equal(root.name, 'Card');

  const crowded = { id: '0:1', type: 'CANVAS', children: [CARD, { ...CARD, id: '9:9' }] };
  await assert.rejects(
    readFigmaFrame({
      token: 't',
      link: 'https://www.figma.com/design/AbC/S?node-id=0-1',
      ...figmaApi(crowded),
    }),
    /whole page/,
  );
  await assert.rejects(
    readFigmaFrame({
      token: null,
      link: 'https://www.figma.com/design/AbC/S?node-id=1-2',
      ...figmaApi(CARD),
    }),
    (error) => error.code === 'missing_token',
  );
  await assert.rejects(
    readFigmaFrame({ token: 't', link: 'https://www.figma.com/design/AbC/S', ...figmaApi(CARD) }),
    /Copy link to selection/,
  );
});

test('a frame nested past the sidecar depth limit is refused before anything is imported', async () => {
  let deep = { id: '9:0', type: 'RECTANGLE', absoluteBoundingBox: at(0, 0, 1, 1) };
  for (let level = 1; level < 49; level += 1)
    deep = {
      id: `9:${String(level)}`,
      type: 'FRAME',
      absoluteBoundingBox: at(0, 0, 1, 1),
      children: [deep],
    };
  const api = figmaApi(deep);
  await assert.rejects(
    readFigmaFrame({ token: 't', link: 'https://www.figma.com/design/AbC/S?node-id=9-48', ...api }),
    /48 deep/,
  );
  assert.deepEqual(api.imported, []);
});

test('an image fill past the canvas image limit is left out, and the frame still imports', async () => {
  const api = figmaApi(CARD);
  const fetch = api.fetch;
  api.fetch = async (url, init) =>
    url === 'https://s3/photo'
      ? new Response(Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]))
      : fetch(url, init);
  const { root } = await readFigmaFrame({
    token: 't',
    link: 'https://www.figma.com/design/AbC/S?node-id=1-2',
    ...api,
  });
  assert.deepEqual(api.imported, ['figma.svg']);
  assert.deepEqual(root.fills, [{ kind: 'solid', color: '#ffffff' }]);
});

test('a picture download that breaks mid-stream reads as Figma unreachable', async () => {
  const api = figmaApi(CARD);
  const fetch = api.fetch;
  api.fetch = async (url, init) =>
    url === 'https://s3/photo'
      ? new Response(
          new ReadableStream({
            pull(controller) {
              controller.error(new Error('socket hang up'));
            },
          }),
        )
      : fetch(url, init);
  await assert.rejects(
    readFigmaFrame({ token: 't', link: 'https://www.figma.com/design/AbC/S?node-id=1-2', ...api }),
    { code: 'unreachable' },
  );
});

test('a layer placed by position keeps its constraints, text its auto resize, and its fonts embed', async () => {
  const note = {
    id: '2:2',
    type: 'TEXT',
    name: 'Note',
    absoluteBoundingBox: at(300, 10, 80, 19),
    constraints: { horizontal: 'RIGHT', vertical: 'TOP_BOTTOM' },
    characters: 'Saved',
    style: {
      fontFamily: 'Inter',
      fontWeight: 500,
      fontSize: 16,
      lineHeightPx: 19.36,
      lineHeightUnit: 'INTRINSIC_%',
      textAutoResize: 'WIDTH_AND_HEIGHT',
    },
  };
  const board = {
    id: '2:1',
    type: 'FRAME',
    name: 'Board',
    absoluteBoundingBox: at(0, 0, 400, 300),
    children: [note, { ...note, id: '2:3', style: { ...note.style, fontFamily: 'SF Pro' } }],
  };
  const api = figmaApi(board);
  const latin = 'https://fonts.gstatic.com/s/inter/latin.woff2';
  const figma = api.fetch;
  const fetch = async (url, init) => {
    if (url === 'https://fonts.googleapis.com/css2?family=Inter:ital,wght@0,500')
      return new Response(
        `@font-face { src: url(${latin}) format('woff2'); unicode-range: U+0000-00FF; }`,
      );
    if (url.startsWith('https://fonts.googleapis.com/')) return new Response('', { status: 400 });
    if (url === latin) return new Response(Buffer.from('wOF2data'));
    return figma(url, init);
  };
  const imported = await readFigmaFrame({
    token: 't',
    link: 'https://www.figma.com/design/AbC/S?node-id=2-1',
    ...api,
    fetch,
  });
  const [text] = imported.root.children;
  assert.equal(imported.root.constraints, null);
  assert.deepEqual(
    [text.x, text.constraints, text.sizing, text.lineHeight],
    [300, { horizontal: 'end', vertical: 'stretch' }, { width: 'hug', height: 'hug' }, 19.36],
  );
  assert.deepEqual(imported.fonts, [
    {
      family: 'Inter',
      italic: false,
      weight: [500, 500],
      unicodeRange: 'U+0000-00FF',
      woff2: Buffer.from('wOF2data').toString('base64'),
    },
  ]);
  assert.deepEqual(imported.missingFonts, ['SF Pro']);
});
