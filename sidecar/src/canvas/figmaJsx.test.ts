import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  FigmaAutoLayout,
  FigmaBox,
  FigmaConstraint,
  FigmaFont,
  FigmaNode,
  FigmaText,
} from '@droidex/protocol';
import { compileInput } from '../testing/canvasCompilerSupport.js';
import { CompilerWorker } from './compiler.js';
import { figmaFontSheets, figmaFrameSource } from './figmaJsx.js';
import { figmaRootSchema, figmaSeedSchema } from './figmaSchema.js';

const LINK = 'https://www.figma.com/design/AbC123/Shop?node-id=1-2';
const ASSET = 'b'.repeat(64);

function frame(overrides: Partial<FigmaBox>): FigmaBox {
  return {
    kind: 'box',
    name: 'Frame 1',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    absolute: false,
    sizing: null,
    constraints: null,
    opacity: 1,
    layout: null,
    fills: [],
    stroke: null,
    radius: [0, 0, 0, 0],
    shadows: [],
    clips: false,
    children: [],
    ...overrides,
  };
}

function label(characters: string, overrides: Partial<FigmaText> = {}): FigmaText {
  return {
    kind: 'text',
    name: characters,
    x: 0,
    y: 0,
    width: 80,
    height: 20,
    absolute: false,
    sizing: { width: 'hug', height: 'hug' },
    constraints: null,
    opacity: 1,
    characters,
    color: '#111111',
    fontFamily: 'Open Sans',
    fontWeight: 600,
    fontSize: 16,
    italic: false,
    lineHeight: 24,
    letterSpacing: 0,
    align: 'left',
    textCase: 'none',
    decoration: 'none',
    ...overrides,
  };
}

const CARD = frame({
  name: 'Product card',
  width: 320,
  height: 200,
  fills: [{ kind: 'solid', color: '#ffffff' }],
  radius: [12, 12, 12, 12],
  stroke: { color: '#e5e5e5', weight: 1, align: 'inside' },
  shadows: [{ inset: false, x: 0, y: 4, blur: 12, spread: 0, color: '#00000014' }],
  clips: true,
  layout: {
    direction: 'column',
    gap: 8,
    padding: [16, 24, 16, 24],
    justify: 'start',
    align: 'start',
    wrap: false,
  },
  children: [
    frame({
      name: 'Hero',
      x: 24,
      y: 16,
      width: 272,
      height: 96,
      sizing: { width: 'fill', height: 'fixed' },
      fills: [{ kind: 'image', assetId: ASSET, fit: 'cover', opacity: 1 }],
    }),
    label('Ceramic mug\n12 oz', { x: 24, y: 120 }),
    {
      kind: 'picture',
      name: 'Icon',
      x: 290,
      y: 8,
      width: 20,
      height: 20,
      absolute: true,
      sizing: { width: 'fixed', height: 'fixed' },
      constraints: { horizontal: 'end', vertical: 'start' },
      opacity: 0.5,
      assetId: ASSET,
    },
  ],
});

test('auto layout becomes flex filling the frame, and the design compiles', async (t) => {
  const mainTsx = figmaFrameSource(LINK, CARD);
  // The icon reaches into a rounded corner, so the card keeps Figma's clip.
  assert.equal(
    mainTsx,
    `// Imported from Figma: ${LINK}
export default function Design() {
  return (
    <div className="w-full min-h-screen antialiased relative flex flex-col gap-[8px] py-[16px] px-[24px] items-start bg-[#ffffff] rounded-[12px] shadow-[inset_0_0_0_1px_#e5e5e5,0px_4px_12px_0px_#00000014] overflow-hidden">
      {/* Hero */}
      <div className="h-[96px] shrink-0 self-stretch relative isolate">
        <img className="absolute inset-0 -z-10 h-full w-full rounded-[inherit] object-cover" src="canvas-asset:${ASSET}" alt="" />
      </div>
      <p className="font-['Open_Sans',sans-serif] text-[16px] font-semibold leading-[24px] text-[#111111] whitespace-pre">{"Ceramic mug\\n12 oz"}</p>
      {/* Icon */}
      <img className="block absolute right-[10px] w-[20px] top-[8px] h-[20px] opacity-[0.5]" src="canvas-asset:${ASSET}" alt="" />
    </div>
  );
}
`,
  );

  const compiler = new CompilerWorker();
  t.after(() => compiler.terminate());
  const design = await compiler.compile(
    compileInput({ 'main.tsx': mainTsx }),
    new AbortController().signal,
  );
  assert.deepEqual(design.diagnostics, []);
});

const ROW: FigmaAutoLayout = {
  direction: 'row',
  gap: 20,
  padding: [0, 0, 0, 0],
  justify: 'start',
  align: 'center',
  wrap: false,
};

test('a row shrinks fixed cells in proportion, grows a fixed height, and keeps hugging text on one line', () => {
  const cell = (characters: string, width: number) =>
    label(characters, { width, sizing: { width: 'fixed', height: 'hug' } });
  const mainTsx = figmaFrameSource(
    LINK,
    frame({
      width: 1440,
      height: 900,
      clips: true,
      layout: { ...ROW, direction: 'column', gap: 0, padding: [48, 48, 48, 48], align: 'start' },
      children: [
        frame({
          name: 'Header',
          width: 1344,
          height: 24,
          sizing: { width: 'fill', height: 'hug' },
          layout: { ...ROW, gap: 0, justify: 'between' },
          children: [
            label('DROIDEX'),
            frame({
              name: 'Swatch',
              width: 24,
              height: 24,
              sizing: { width: 'fixed', height: 'fixed' },
              fills: [{ kind: 'solid', color: '#d9573b' }],
            }),
          ],
        }),
        frame({
          name: 'Spec row',
          width: 1344,
          height: 64,
          sizing: { width: 'fill', height: 'fixed' },
          clips: true,
          layout: ROW,
          children: [cell('Role', 180), cell('Inter 600 / 48 / 56', 790), cell('Aa', 334)],
        }),
      ],
    }),
  );
  const font =
    "font-['Open_Sans',sans-serif] text-[16px] font-semibold leading-[24px] text-[#111111]";
  assert.equal(
    mainTsx.split('\n').slice(3, 15).join('\n'),
    `    <div className="w-full min-h-screen antialiased flex flex-col p-[48px] items-start">
      {/* Header */}
      <div className="self-stretch flex justify-between items-center">
        <p className="${font} whitespace-nowrap">{"DROIDEX"}</p>
        {/* Swatch */}
        <div className="w-[24px] shrink-0 h-[24px] bg-[#d9573b]" />
      </div>
      {/* Spec row */}
      <div className="min-h-[64px] self-stretch flex gap-[20px] items-center">
        <p className="basis-[180px] min-w-0 ${font}">{"Role"}</p>
        <p className="basis-[790px] min-w-0 ${font}">{"Inter 600 / 48 / 56"}</p>
        <p className="basis-[334px] min-w-0 ${font}">{"Aa"}</p>`,
  );
});

test('a fill shares the row from its own width, and a row of labels wraps with some space kept', () => {
  const tab = (characters: string) => label(characters, { width: 60 });
  const mainTsx = figmaFrameSource(
    LINK,
    frame({
      width: 1000,
      layout: { ...ROW, gap: 0, padding: [0, 0, 0, 0] },
      children: [
        frame({
          name: 'Index',
          width: 600,
          height: 24,
          sizing: { width: 'fill', height: 'hug' },
          layout: { ...ROW, gap: 0, justify: 'between' },
          children: [tab('01 Identity'), tab('02 Palette'), tab('03 Type')],
        }),
        frame({
          name: 'Ruler',
          width: 400,
          height: 24,
          sizing: { width: 'fixed', height: 'hug' },
          layout: ROW,
          children: [label('8  20  46', { sizing: { width: 'fixed', height: 'hug' } })],
        }),
      ],
    }),
  );
  assert.match(
    mainTsx,
    /<div className="flex-\[1_1_600px\] min-w-0 flex flex-wrap gap-x-\[16px\] justify-between/,
  );
  assert.match(mainTsx, /whitespace-nowrap">\{"01 Identity"\}/);
  assert.match(mainTsx, /<div className="basis-\[400px\] min-w-0 flex gap-\[20px\]/);
  assert.match(mainTsx, /whitespace-pre-wrap">\{"8 {2}20 {2}46"\}/);
});

test('a box that places its layers by position keeps its width in a row and a column', () => {
  const ruler = frame({
    name: 'Ruler',
    width: 600,
    height: 120,
    sizing: { width: 'fixed', height: 'fixed' },
    children: [label('content starts 20', { x: 210, y: 10, sizing: null })],
  });
  for (const direction of ['row', 'column'] as const) {
    const mainTsx = figmaFrameSource(
      LINK,
      frame({ width: 1000, layout: { ...ROW, direction }, children: [ruler] }),
    );
    assert.match(mainTsx, /<div className="[^"]*w-\[600px\][^"]*relative/);
    assert.doesNotMatch(mainTsx, /basis-\[600px\]|max-w-full/);
  }
});

test('a fill beside a drawing takes what is left and wraps below it when narrow', () => {
  const mainTsx = figmaFrameSource(
    LINK,
    frame({
      width: 1000,
      layout: { ...ROW, gap: 0 },
      children: [
        frame({
          name: 'Ruler',
          width: 600,
          height: 120,
          sizing: { width: 'fixed', height: 'fixed' },
          children: [label('20', { x: 210, y: 10, sizing: null })],
        }),
        label('Fill starts at 8px', { width: 400, sizing: { width: 'fill', height: 'hug' } }),
      ],
    }),
  );
  assert.match(mainTsx, /antialiased flex flex-wrap/);
  assert.match(mainTsx, /<p className="flex-1 min-w-\[240px\] /);
});

test('a fill beside a picture takes what is left and wraps below it when narrow', () => {
  const mainTsx = figmaFrameSource(
    LINK,
    frame({
      width: 1000,
      layout: { ...ROW, gap: 0 },
      children: [
        {
          kind: 'picture',
          name: 'Hero',
          x: 0,
          y: 0,
          width: 600,
          height: 120,
          absolute: false,
          sizing: { width: 'fixed', height: 'fixed' },
          constraints: { horizontal: 'start', vertical: 'start' },
          opacity: 1,
          assetId: ASSET,
        },
        label('Caption', { width: 400, sizing: { width: 'fill', height: 'hug' } }),
      ],
    }),
  );
  assert.match(mainTsx, /antialiased flex flex-wrap/);
  assert.match(mainTsx, /<p className="flex-1 min-w-\[240px\] /);
});

test('a layer placed by position follows its constraints', () => {
  const at = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
  const shape = (
    horizontal: FigmaConstraint,
    vertical: FigmaConstraint,
    place: ReturnType<typeof at>,
  ) => frame({ ...place, radius: 'full', constraints: { horizontal, vertical } });
  const mainTsx = figmaFrameSource(
    LINK,
    frame({
      width: 400,
      height: 300,
      children: [
        label('Hi', {
          ...at(4, -2, 80, 20),
          sizing: { width: 'fixed', height: 'hug' },
          constraints: { horizontal: 'start', vertical: 'start' },
        }),
        label('Go', {
          ...at(210, 10, 30, 20),
          constraints: { horizontal: 'center', vertical: 'end' },
        }),
        shape('stretch', 'end', at(10, 20, 380, 40)),
        shape('center', 'center', at(180, 130, 40, 40)),
        shape('scale', 'scale', at(100, 75, 200, 150)),
      ],
    }),
  );
  const placed = [...mainTsx.matchAll(/className="(absolute[^"]*?) (?:font-|rounded-full)/g)];
  assert.deepEqual(
    placed.map(([, classes]) => classes),
    [
      'absolute left-[4px] w-[80px] top-[-2px]',
      'absolute left-[calc(50%+25px)] -translate-x-1/2 bottom-[270px]',
      'absolute left-[10px] right-[10px] bottom-[240px] h-[40px]',
      'absolute left-[50%] -translate-x-1/2 w-[40px] top-[50%] -translate-y-1/2 h-[40px]',
      'absolute left-[25%] w-[50%] top-[25%] h-[50%]',
    ],
  );
});

test('a clip stays only where a child paints past the box or into a rounded corner', () => {
  const clips = (parent: Partial<FigmaBox>, child: FigmaNode) =>
    figmaFrameSource(LINK, frame({ clips: true, ...parent, children: [child] })).includes(
      'overflow-hidden',
    );
  const shape = (overrides: Partial<FigmaBox>) =>
    frame({ width: 20, height: 20, fills: [{ kind: 'solid', color: '#000000' }], ...overrides });
  const shadow = { inset: false, x: 0, y: 8, blur: 80, spread: 0, color: '#00000040' };
  assert.equal(clips({}, shape({ x: 10, y: 10 })), false);
  assert.equal(clips({}, shape({ x: -10, y: 10 })), true);
  assert.equal(clips({}, shape({ x: 10, y: 10, shadows: [shadow] })), true);
  assert.equal(clips({ radius: [12, 12, 12, 12] }, shape({ x: 0, y: 0 })), true);
  assert.equal(clips({ radius: [12, 12, 12, 12] }, label('Hi', { x: 0, y: 0 })), false);
});

test('fonts become a stylesheet per family that compiles, and text falls back to its kind', async (t) => {
  const woff2 = Buffer.from('wOF2').toString('base64');
  const font = (family: string, italic: boolean, weight: [number, number]): FigmaFont => ({
    family,
    italic,
    weight,
    unicodeRange: 'U+0000-00FF, U+0131',
    woff2,
  });
  const sheets = figmaFontSheets([
    font('Inter', false, [400, 600]),
    font('JetBrains Mono', false, [400, 400]),
    font('Inter', true, [400, 400]),
  ]);
  assert.deepEqual([...sheets.keys()], ['fonts/inter.css', 'fonts/jetbrains-mono.css']);
  assert.equal(
    sheets.get('fonts/jetbrains-mono.css'),
    `/* JetBrains Mono, from Google Fonts. */
@font-face {
  font-family: 'JetBrains Mono';
  font-style: normal;
  font-weight: 400;
  src: url(data:font/woff2;base64,${woff2}) format('woff2');
  unicode-range: U+0000-00FF, U+0131;
}
`,
  );
  assert.match(sheets.get('fonts/inter.css') ?? '', /font-weight: 400 600;[^]*font-style: italic;/);

  const mainTsx = figmaFrameSource(
    LINK,
    frame({
      children: [
        label('a', { fontFamily: 'JetBrains Mono', lineHeight: null }),
        label('b', { fontFamily: 'Noto Serif' }),
      ],
    }),
  );
  assert.match(mainTsx, /font-\['JetBrains_Mono',monospace\] [^"]* leading-\[normal\]/);
  assert.match(mainTsx, /font-\['Noto_Serif',serif\]/);
  const compiler = new CompilerWorker();
  t.after(() => compiler.terminate());
  const design = await compiler.compile(
    compileInput({ 'main.tsx': mainTsx, ...Object.fromEntries(sheets) }),
    new AbortController().signal,
  );
  assert.deepEqual(design.diagnostics, []);
  assert.match(design.html, /font-family: 'JetBrains Mono';/);
});

test('negative spacing overlaps laid-out children with negative margins, not a gap', () => {
  const stack = (direction: 'row' | 'column') =>
    figmaFrameSource(
      LINK,
      frame({
        layout: {
          direction,
          gap: -12,
          padding: [0, 0, 0, 0],
          justify: 'start',
          align: 'start',
          wrap: false,
        },
        children: [
          frame({ name: 'A', width: 40, height: 40 }),
          frame({ name: 'Badge', absolute: true }),
          frame({ name: 'B', width: 40, height: 40 }),
        ],
      }),
    );
  const row = stack('row');
  assert.doesNotMatch(row, /gap-/);
  assert.match(row, /<div className="w-\[40px\] shrink-0 h-\[40px\]" \/>/);
  assert.match(row, /<div className="w-\[40px\] shrink-0 h-\[40px\] -ml-\[12px\]" \/>/);
  assert.doesNotMatch(row, /absolute[^"]*-ml-/);
  assert.match(stack('column'), /w-\[40px\] max-w-full -mt-\[12px\]" \/>/);
});

test('a centred stroke straddles the edge, and fills keep their stack order', () => {
  const mainTsx = figmaFrameSource(
    LINK,
    frame({
      stroke: { color: '#000000', weight: 2, align: 'center' },
      fills: [
        { kind: 'solid', color: '#ffffff' },
        {
          kind: 'linear',
          angle: 90,
          stops: [
            { color: '#ff0000', position: 0 },
            { color: '#0000ff', position: 1 },
          ],
        },
        { kind: 'solid', color: '#00000080' },
      ],
    }),
  );
  assert.match(mainTsx, /shadow-\[inset_0_0_0_1px_#000000,0_0_0_1px_#000000\]/);
  assert.match(
    mainTsx,
    / bg-\[#ffffff\] bg-\[image:linear-gradient\(#00000080,#00000080\),linear-gradient\(90deg,#ff0000_0%,#0000ff_100%\)\]/,
  );
});

test('a link is written on one comment line', () => {
  const mainTsx = figmaFrameSource(`${LINK}\u2028alert(1)`, frame({}));
  assert.equal(mainTsx.split(/[\n\u2028]/)[0], `// Imported from Figma: ${LINK}alert(1)`);
});

test('the seed refuses values a class cannot carry, and frames past the layer limit', () => {
  const seed = (root: FigmaBox, fonts: unknown[] = []) =>
    figmaSeedSchema.safeParse({ kind: 'figma', link: LINK, root, fonts });
  assert.equal(seed(CARD).success, true);
  assert.equal(
    figmaSeedSchema.safeParse({ kind: 'figma', link: `${LINK}\u2028x`, root: CARD, fonts: [] })
      .success,
    false,
  );
  assert.equal(
    figmaSeedSchema.safeParse({ kind: 'figma', link: 'https://evil.test/x', root: CARD, fonts: [] })
      .success,
    false,
  );
  assert.equal(seed(frame({ fills: [{ kind: 'solid', color: 'red] p-[9' }] })).success, false);
  assert.equal(seed(frame({ children: [label('x', { fontFamily: "Inter']" })] })).success, false);
  const font = {
    family: 'Inter',
    italic: false,
    weight: [400, 400],
    unicodeRange: 'U+0-FF',
    woff2: 'd09GMg==',
  };
  assert.equal(seed(CARD, [font]).success, true);
  assert.equal(seed(CARD, [{ ...font, unicodeRange: 'U+0-FF; } * { color: red' }]).success, false);
  assert.equal(seed(CARD, [{ ...font, woff2: 'd09GMg==) } x {' }]).success, false);
  const many: FigmaNode[] = Array.from({ length: 2000 }, () => frame({}));
  assert.equal(figmaRootSchema.safeParse(frame({ children: many })).success, false);
});
