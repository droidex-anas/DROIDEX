import assert from 'node:assert/strict';
import test from 'node:test';
import type { FigmaBox, FigmaNode, FigmaText } from '@droidex/protocol';
import { compileInput } from '../testing/canvasCompilerSupport.js';
import { CompilerWorker } from './compiler.js';
import { figmaFrameSource } from './figmaJsx.js';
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
      width: 272,
      height: 96,
      sizing: { width: 'fill', height: 'fixed' },
      fills: [{ kind: 'image', assetId: ASSET, fit: 'cover', opacity: 1 }],
    }),
    label('Ceramic mug\n12 oz'),
    {
      kind: 'picture',
      name: 'Icon',
      x: 290,
      y: 8,
      width: 20,
      height: 20,
      absolute: true,
      sizing: { width: 'fixed', height: 'fixed' },
      opacity: 0.5,
      assetId: ASSET,
    },
  ],
});

test('auto layout becomes flex with Tailwind classes, and the design compiles', async (t) => {
  const mainTsx = figmaFrameSource(LINK, CARD);
  assert.equal(
    mainTsx,
    `// Imported from Figma: ${LINK}
export default function Design() {
  return (
    <div className="w-[320px] h-[200px] relative flex flex-col gap-[8px] py-[16px] px-[24px] justify-start items-start bg-[#ffffff] rounded-[12px] shadow-[inset_0_0_0_1px_#e5e5e5,0px_4px_12px_0px_#00000014] overflow-hidden">
      {/* Hero */}
      <div className="flex-1 min-h-0 self-stretch relative" />
      <p className="shrink-0 whitespace-pre font-['Open_Sans'] text-[16px] font-semibold leading-[24px] text-[#111111]">{"Ceramic mug\\n12 oz"}</p>
      {/* Icon */}
      <img className="block absolute left-[290px] top-[8px] w-[20px] h-[20px] opacity-[0.5]" src="canvas-asset:${ASSET}" alt="" />
    </div>
  );
}
`.replace(
      '<div className="flex-1 min-h-0 self-stretch relative" />',
      `<div className="shrink-0 h-[96px] self-stretch relative isolate">
        <img className="absolute inset-0 -z-10 h-full w-full rounded-[inherit] object-cover" src="canvas-asset:${ASSET}" alt="" />
      </div>`,
    ),
  );

  const compiler = new CompilerWorker();
  t.after(() => compiler.terminate());
  const design = await compiler.compile(
    compileInput({ 'main.tsx': mainTsx }),
    new AbortController().signal,
  );
  assert.deepEqual(design.diagnostics, []);
});

test('a plain frame places each child absolutely, and text keeps its width to wrap', () => {
  const mainTsx = figmaFrameSource(
    LINK,
    frame({
      children: [
        label('Hi', { x: 4, y: -2, sizing: null }),
        frame({ x: 10, y: 20, width: 30, height: 40, radius: 'full' }),
      ],
    }),
  );
  assert.match(mainTsx, /<p className="absolute left-\[4px\] top-\[-2px\] w-\[80px\] font-/);
  assert.match(
    mainTsx,
    /<div className="absolute left-\[10px\] top-\[20px\] w-\[30px\] h-\[40px\] rounded-full" \/>/,
  );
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
  assert.match(row, /<div className="shrink-0 w-\[40px\] h-\[40px\] relative" \/>/);
  assert.match(row, /<div className="shrink-0 w-\[40px\] h-\[40px\] -ml-\[12px\] relative" \/>/);
  assert.doesNotMatch(row, /absolute[^"]*-ml-/);
  assert.match(stack('column'), /w-\[40px\] -mt-\[12px\] relative" \/>/);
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
  const seed = (root: FigmaBox) => figmaSeedSchema.safeParse({ kind: 'figma', link: LINK, root });
  assert.equal(seed(CARD).success, true);
  assert.equal(
    figmaSeedSchema.safeParse({ kind: 'figma', link: `${LINK}\u2028x`, root: CARD }).success,
    false,
  );
  assert.equal(
    figmaSeedSchema.safeParse({ kind: 'figma', link: 'https://evil.test/x', root: CARD }).success,
    false,
  );
  assert.equal(seed(frame({ fills: [{ kind: 'solid', color: 'red] p-[9' }] })).success, false);
  assert.equal(seed(frame({ children: [label('x', { fontFamily: "Inter']" })] })).success, false);
  const many: FigmaNode[] = Array.from({ length: 2000 }, () => frame({}));
  assert.equal(figmaRootSchema.safeParse(frame({ children: many })).success, false);
});
