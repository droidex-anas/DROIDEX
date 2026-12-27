import assert from 'node:assert/strict';
import test from 'node:test';
import type { FigmaBox, FigmaNode, FigmaText } from '@droidex/protocol';
import { figmaRootSchema, figmaSeedSchema } from '@droidex/protocol/wire';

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
