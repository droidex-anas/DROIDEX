// A Figma frame drawn as the design's own JSX: auto layout becomes flex, other
// frames place their children by their constraints, and every value is a
// Tailwind class so an agent can move it onto the design system's tokens.
// figmaSchema already checked colours and font names to characters an
// arbitrary value can carry.
//
// A canvas frame is a viewport the user resizes, so the drawing is fluid: at
// Figma's own width it lays out as Figma did, and narrower it reflows like a
// web page instead of overflowing or cutting its text.

import type {
  FigmaAutoLayout,
  FigmaBox,
  FigmaConstraint,
  FigmaFill,
  FigmaFont,
  FigmaNode,
  FigmaPicture,
  FigmaSizing,
  FigmaText,
} from '@droidex/protocol';
import { canvasError } from './canvasError.js';
import { CANVAS_LIMITS } from './schema.js';

// Figma's default layer names say nothing an agent can use.
const DEFAULT_NAME =
  /^(?:frame|group|rectangle|ellipse|vector|line|polygon|star|text|union|subtract|intersect|exclude|image|auto layout)(?: \d+)?$/i;

const FIXED: { width: FigmaSizing; height: FigmaSizing } = { width: 'fixed', height: 'fixed' };
const START: { horizontal: FigmaConstraint; vertical: FigmaConstraint } = {
  horizontal: 'start',
  vertical: 'start',
};
const HORIZONTAL = {
  constraint: 'horizontal',
  offset: 'x',
  size: 'width',
  start: 'left',
  end: 'right',
  centre: '-translate-x-1/2',
} as const;
const VERTICAL = {
  constraint: 'vertical',
  offset: 'y',
  size: 'height',
  start: 'top',
  end: 'bottom',
  centre: '-translate-y-1/2',
} as const;
/** Figma's fractional positions; a child this close to an edge has not crossed it. */
const EDGE_PX = 0.5;
/** The narrowest a fill beside a drawing gets before it wraps below it. */
const FILL_MIN_WIDTH = 240;

const WEIGHTS: Record<number, string> = {
  100: 'font-thin',
  200: 'font-extralight',
  300: 'font-light',
  400: 'font-normal',
  500: 'font-medium',
  600: 'font-semibold',
  700: 'font-bold',
  800: 'font-extrabold',
  900: 'font-black',
};

/** `main.tsx` for a frame seeded from a Figma link. */
export function figmaFrameSource(link: string, root: FigmaBox): string {
  // The frame starts at Figma's size, so filling it draws Figma's layout.
  // Figma draws text with greyscale antialiasing, as `antialiased` does.
  const body = box(root, ['w-full', 'min-h-screen', 'antialiased'], '    ');
  const mainTsx = `// Imported from Figma: ${link.replace(/[\r\n\u2028\u2029]/g, '')}\nexport default function Design() {\n  return (\n${body}\n  );\n}\n`;
  if (Buffer.byteLength(mainTsx, 'utf8') > CANVAS_LIMITS.maxFileBytes)
    throw canvasError(
      'invalid_input',
      'This Figma frame is too large to draw as one design. Import a smaller frame.',
    );
  return mainTsx;
}

/**
 * The frame's fonts, a stylesheet per family by path. Each embeds its WOFF2
 * files, so the preview, which has no network, sets the text in them.
 */
export function figmaFontSheets(fonts: readonly FigmaFont[]): Map<string, string> {
  const sheets = new Map<string, string>();
  for (const font of fonts) {
    const path = `fonts/${font.family.toLowerCase().replace(/ /g, '-')}.css`;
    const [from, to] = font.weight;
    const face = `@font-face {
  font-family: '${font.family}';
  font-style: ${font.italic ? 'italic' : 'normal'};
  font-weight: ${from === to ? String(from) : `${String(from)} ${String(to)}`};
  src: url(data:font/woff2;base64,${font.woff2}) format('woff2');
  unicode-range: ${font.unicodeRange};
}
`;
    sheets.set(path, (sheets.get(path) ?? `/* ${font.family}, from Google Fonts. */\n`) + face);
  }
  // Main embeds only what fits beside main.tsx, so this holds for any frame it read.
  let bytes = 0;
  for (const sheet of sheets.values()) {
    const size = Buffer.byteLength(sheet, 'utf8');
    bytes += size;
    if (size > CANVAS_LIMITS.maxFileBytes)
      throw canvasError('invalid_input', 'A font in this Figma frame is too large to embed.');
  }
  if (bytes > CANVAS_LIMITS.maxDesignSourceBytes - CANVAS_LIMITS.maxFileBytes)
    throw canvasError('invalid_input', 'This Figma frame’s fonts are too large to embed.');
  return sheets;
}

function node(child: FigmaNode, parent: FigmaBox, indent: string, overlap = ''): string {
  const placement = overlap === '' ? placed(child, parent) : [...placed(child, parent), overlap];
  if (child.kind === 'box') return box(child, placement, indent);
  if (child.kind === 'text') return text(child, placement, indent);
  return picture(child, placement, indent);
}

/** Where a child sits: by its sizing in an auto layout, or by its constraints. */
function placed(child: FigmaNode, parent: FigmaBox): string[] {
  if (parent.layout === null || child.absolute) return pinned(child, parent);
  return parent.layout.direction === 'row' ? inRow(child, parent) : inColumn(child);
}

// A row is where space runs out as the frame narrows. Each width Figma laid
// out is the item's basis, so at Figma's width the row is Figma's and
// narrower its columns give way in proportion: a fill also shares any extra
// room, a fixed width holding text only shrinks, and a picture or shape stays
// put. A fixed height becomes a minimum where text could need more of it.
function inRow(child: FigmaNode, parent: FigmaBox): string[] {
  const { width, height } = child.sizing ?? FIXED;
  const wraps = holdsText(child);
  const classes: string[] = [];
  if (width === 'fill' && holdsDrawing(parent))
    // Beside a picture or drawing that keeps its width, the fill takes what is left and
    // drops below it once that is too little to read.
    classes.push('flex-1', `min-w-[${px(Math.min(child.width, FILL_MIN_WIDTH))}]`);
  else if (width === 'fill') classes.push(`flex-[1_1_${px(child.width)}]`, 'min-w-0');
  else if (width === 'fixed')
    classes.push(
      ...(wraps && !drawing(child)
        ? [`basis-[${px(child.width)}]`, 'min-w-0']
        : [`w-[${px(child.width)}]`, 'shrink-0']),
    );
  if (height === 'fill') classes.push('self-stretch');
  else if (height === 'fixed') classes.push(`${wraps ? 'min-h' : 'h'}-[${px(child.height)}]`);
  return classes;
}

// A column grows down as its text wraps, and a fixed width gives way to a
// narrower column; preflight already does that for a picture.
function inColumn(child: FigmaNode): string[] {
  const { width, height } = child.sizing ?? FIXED;
  const wraps = holdsText(child);
  const classes: string[] = [];
  if (height === 'fill') classes.push('flex-1');
  else if (height === 'fixed')
    classes.push(
      ...(wraps ? [`min-h-[${px(child.height)}]`] : [`h-[${px(child.height)}]`, 'shrink-0']),
    );
  if (width === 'fill') classes.push('self-stretch');
  else if (width === 'fixed')
    classes.push(
      `w-[${px(child.width)}]`,
      ...(child.kind === 'picture' || drawing(child) ? [] : ['max-w-full']),
    );
  return classes;
}

/** A layer placed by position, each axis following its constraint from where Figma drew it. */
function pinned(child: FigmaNode, parent: FigmaBox): string[] {
  const sizing = child.sizing ?? FIXED;
  // Text sizes its own height, and grows from its pin as it wraps.
  let height: string | null = holdsText(child) ? 'min-h' : 'h';
  if (child.kind === 'text' || sizing.height === 'hug') height = null;
  return [
    'absolute',
    ...pin(HORIZONTAL, child, parent, sizing.width === 'hug' ? null : 'w'),
    ...pin(VERTICAL, child, parent, height),
  ];
}

/** One axis of a pinned layer; `length` names its size class, or null where its content sizes it. */
function pin(
  axis: typeof HORIZONTAL | typeof VERTICAL,
  child: FigmaNode,
  parent: FigmaBox,
  length: string | null,
): string[] {
  const offset = child[axis.offset];
  const size = child[axis.size];
  const room = parent[axis.size];
  const sized = length === null ? [] : [`${length}-[${px(size)}]`];
  const after = room - offset - size;
  const constraint = (child.constraints ?? START)[axis.constraint];
  if (constraint === 'end') return [`${axis.end}-[${px(after)}]`, ...sized];
  if (constraint === 'stretch')
    return [`${axis.start}-[${px(offset)}]`, `${axis.end}-[${px(after)}]`];
  if (constraint === 'center')
    return [`${axis.start}-[${fromCentre(offset + size / 2 - room / 2)}]`, axis.centre, ...sized];
  if (constraint === 'scale' && room > 0)
    return [
      `${axis.start}-[${percent(offset / room)}]`,
      ...(length === null ? [] : [`${length}-[${percent(size / room)}]`]),
    ];
  return [`${axis.start}-[${px(offset)}]`, ...sized];
}

/** The parent's centre line, moved by `shift` pixels. */
function fromCentre(shift: number): string {
  if (number(shift) === '0') return '50%';
  return `calc(50%${shift < 0 ? '-' : '+'}${px(Math.abs(shift))})`;
}

/** Text, or a box holding some: what wraps onto more lines as the frame narrows. */
function holdsText(figma: FigmaNode): boolean {
  return figma.kind === 'text' || (figma.kind === 'box' && figma.children.some(holdsText));
}

/** A row holding a picture or drawing wraps, since neither will give way. */
function holdsDrawing(figma: FigmaBox): boolean {
  return figma.children.some(
    (child) => !child.absolute && (child.kind === 'picture' || drawing(child)),
  );
}

/**
 * A box that places its layers by position is a drawing: narrower, its
 * layers would spill out of it, so it keeps Figma's width.
 */
function drawing(figma: FigmaNode): boolean {
  return (
    figma.kind === 'box' && figma.children.some((child) => figma.layout === null || child.absolute)
  );
}

/**
 * Figma clips most frames by default, though little reaches their edges. The
 * clip stays where a child paints past the box or into a rounded corner;
 * anywhere else it would only cut text that wraps as the frame narrows.
 */
function clipsChild(figma: FigmaBox): boolean {
  return figma.children.some((child) => paintsPast(child, figma) || paintsCorner(child, figma));
}

function paintsPast(child: FigmaNode, parent: FigmaBox): boolean {
  const reach = paintReach(child) - EDGE_PX;
  return (
    child.x - reach < 0 ||
    child.y - reach < 0 ||
    child.x + child.width + reach > parent.width ||
    child.y + child.height + reach > parent.height
  );
}

/** How far past its box a layer paints: an outer stroke or a shadow. */
function paintReach(figma: FigmaNode): number {
  if (figma.kind !== 'box') return 0;
  const stroke = figma.stroke;
  const outside =
    stroke === null
      ? 0
      : { inside: 0, center: stroke.weight / 2, outside: stroke.weight }[stroke.align];
  const shadows = figma.shadows
    .filter((shadow) => !shadow.inset)
    .map(
      (shadow) => Math.max(Math.abs(shadow.x), Math.abs(shadow.y)) + shadow.blur + shadow.spread,
    );
  return Math.max(outside, ...shadows);
}

/** A picture or a painted box reaching into a corner the parent rounds, which the clip trims. */
function paintsCorner(child: FigmaNode, parent: FigmaBox): boolean {
  const painted =
    child.kind === 'picture' ||
    (child.kind === 'box' &&
      (child.fills.length > 0 || child.stroke !== null || child.shadows.length > 0));
  if (!painted) return false;
  const [topLeft, topRight, bottomRight, bottomLeft] =
    parent.radius === 'full'
      ? Array<number>(4).fill(Math.min(parent.width, parent.height) / 2)
      : parent.radius;
  const left = child.x;
  const top = child.y;
  const right = parent.width - child.x - child.width;
  const bottom = parent.height - child.y - child.height;
  return (
    (left < topLeft && top < topLeft) ||
    (right < topRight && top < topRight) ||
    (right < bottomRight && bottom < bottomRight) ||
    (left < bottomLeft && bottom < bottomLeft)
  );
}

function box(figma: FigmaBox, placement: string[], indent: string): string {
  const classes = [...placement];
  const images = figma.fills.filter((fill) => fill.kind === 'image');
  const positionsChildren =
    images.length > 0 || figma.children.some((child) => figma.layout === null || child.absolute);
  if (positionsChildren && !classes.includes('absolute')) classes.push('relative');
  if (images.length > 0) classes.push('isolate');
  if (figma.layout) classes.push(...autoLayout(figma, figma.layout));
  classes.push(...background(figma.fills));
  classes.push(...corners(figma.radius));
  const shadows = shadowList(figma);
  if (shadows.length > 0) classes.push(`shadow-[${shadows.join(',')}]`);
  if (figma.clips && clipsChild(figma)) classes.push('overflow-hidden');
  classes.push(...opacity(figma.opacity));

  const inner = `${indent}  `;
  const children = [
    ...images.map((fill) => imageFill(fill, inner)),
    ...figma.children.map((child) => {
      const drawn = node(child, figma, inner, overlap(figma, child));
      const label = child.kind === 'text' ? null : layerComment(child.name);
      return label === null ? drawn : `${inner}${label}\n${drawn}`;
    }),
  ];
  const open = `${indent}<div className="${classes.join(' ')}"`;
  if (children.length === 0) return `${open} />`;
  return `${open}>\n${children.join('\n')}\n${indent}</div>`;
}

function autoLayout(figma: FigmaBox, layout: FigmaAutoLayout): string[] {
  const classes = ['flex'];
  if (layout.direction === 'column') classes.push('flex-col');
  const wraps =
    layout.wrap || (layout.direction === 'row' && (hugsAll(figma) || holdsDrawing(figma)));
  if (wraps) classes.push('flex-wrap');
  if (layout.gap > 0) classes.push(`gap-[${px(layout.gap)}]`);
  else if (wraps && layout.justify === 'between') {
    // Space between is Figma's only spacing here; keep some once it runs out.
    const spacing = betweenSpacing(figma, layout);
    if (spacing >= 1) classes.push(`gap-x-[${px(Math.min(spacing, 16))}]`);
  }
  classes.push(...padding(layout.padding));
  if (layout.justify !== 'start')
    classes.push(layout.justify === 'between' ? 'justify-between' : `justify-${layout.justify}`);
  // Flex stretches by default, where Figma starts.
  classes.push(`items-${layout.align}`);
  return classes;
}

/**
 * A row whose items all size to their content, such as labels, tags or
 * buttons, wraps onto another line once they no longer fit, as a web page's
 * would, rather than pressing them together.
 */
function hugsAll(figma: FigmaBox): boolean {
  const items = figma.children.filter((child) => !child.absolute);
  return items.length > 1 && items.every((child) => child.sizing?.width === 'hug');
}

/** The space Figma left between each pair of a space-between row's items. */
function betweenSpacing(figma: FigmaBox, layout: FigmaAutoLayout): number {
  const items = figma.children.filter((child) => !child.absolute);
  const [, right, , left] = layout.padding;
  const used = items.reduce((sum, child) => sum + child.width, 0);
  return (figma.width - left - right - used) / (items.length - 1);
}

/**
 * CSS drops a negative gap, so Figma's negative spacing pulls each laid-out
 * child after the first back over its sibling with a negative margin. Later
 * children paint on top, as in Figma.
 */
function overlap(figma: FigmaBox, child: FigmaNode): string {
  const layout = figma.layout;
  if (layout === null || layout.gap >= 0 || child.absolute) return '';
  const first = figma.children.find((sibling) => !sibling.absolute);
  if (child === first) return '';
  return `${layout.direction === 'row' ? '-ml' : '-mt'}-[${px(-layout.gap)}]`;
}

function padding([top, right, bottom, left]: FigmaAutoLayout['padding']): string[] {
  if (top === right && right === bottom && bottom === left)
    return top === 0 ? [] : [`p-[${px(top)}]`];
  const sides: string[] = [];
  const side = (name: string, value: number) => {
    if (value !== 0) sides.push(`${name}-[${px(value)}]`);
  };
  if (top === bottom) side('py', top);
  else {
    side('pt', top);
    side('pb', bottom);
  }
  if (left === right) side('px', left);
  else {
    side('pl', left);
    side('pr', right);
  }
  return sides;
}

// Figma lists fills bottom first; CSS lists background layers top first. A
// solid at the bottom is the background colour, and every fill above it is a
// layer. Pictures are drawn as images just above all of them (see imageFill).
function background(fills: readonly FigmaFill[]): string[] {
  const painted = fills.filter((fill) => fill.kind !== 'image');
  const bottom = painted.at(0);
  const color = bottom?.kind === 'solid' ? bottom.color : null;
  const layers = (color === null ? painted : painted.slice(1)).reverse().map(backgroundLayer);
  const classes = color === null ? [] : [`bg-[${color}]`];
  if (layers.length > 0) classes.push(`bg-[image:${layers.join(',')}]`);
  return classes;
}

function backgroundLayer(fill: Exclude<FigmaFill, { kind: 'image' }>): string {
  if (fill.kind === 'solid') return `linear-gradient(${fill.color},${fill.color})`;
  const stops = fill.stops.map((stop) => `${stop.color}_${percent(stop.position)}`);
  return `linear-gradient(${number(fill.angle)}deg,${stops.join(',')})`;
}

// Behind the frame's children and inside its corners, as a fill is: the frame
// is isolated, so -z-10 stays above its background.
function imageFill(fill: Extract<FigmaFill, { kind: 'image' }>, indent: string): string {
  const fit = fill.fit === 'cover' ? 'object-cover' : 'object-contain';
  const classes = [
    'absolute inset-0 -z-10 h-full w-full rounded-[inherit]',
    fit,
    ...opacity(fill.opacity),
  ];
  return `${indent}<img className="${classes.join(' ')}" src="canvas-asset:${fill.assetId}" alt="" />`;
}

function corners(radius: FigmaBox['radius']): string[] {
  if (radius === 'full') return ['rounded-full'];
  const [topLeft, topRight, bottomRight, bottomLeft] = radius;
  if (topLeft === topRight && topRight === bottomRight && bottomRight === bottomLeft)
    return topLeft === 0 ? [] : [`rounded-[${px(topLeft)}]`];
  return (
    [
      ['tl', topLeft],
      ['tr', topRight],
      ['br', bottomRight],
      ['bl', bottomLeft],
    ] as const
  )
    .filter(([, value]) => value !== 0)
    .map(([corner, value]) => `rounded-${corner}-[${px(value)}]`);
}

// A stroke is drawn as a spread shadow so, as in Figma, it never moves content.
function shadowList(figma: FigmaBox): string[] {
  const list: string[] = [];
  const stroke = figma.stroke;
  if (stroke) {
    const ring = (inset: boolean, weight: number) =>
      `${inset ? 'inset_' : ''}0_0_0_${px(weight)}_${stroke.color}`;
    if (stroke.align === 'inside') list.push(ring(true, stroke.weight));
    else if (stroke.align === 'outside') list.push(ring(false, stroke.weight));
    else list.push(ring(true, stroke.weight / 2), ring(false, stroke.weight / 2));
  }
  for (const shadow of figma.shadows)
    list.push(
      `${shadow.inset ? 'inset_' : ''}${px(shadow.x)}_${px(shadow.y)}_${px(shadow.blur)}_${px(shadow.spread)}_${shadow.color}`,
    );
  return list;
}

function text(figma: FigmaText, placement: string[], indent: string): string {
  const classes = [...placement];
  classes.push(fontStack(figma.fontFamily));
  classes.push(`text-[${px(figma.fontSize)}]`);
  classes.push(WEIGHTS[Math.min(900, Math.max(100, Math.round(figma.fontWeight / 100) * 100))]);
  // Not preflight's 1.5: the font's own, as Figma's auto line height is.
  classes.push(`leading-[${figma.lineHeight === null ? 'normal' : px(figma.lineHeight)}]`);
  if (figma.letterSpacing !== 0) classes.push(`tracking-[${px(figma.letterSpacing)}]`);
  if (figma.color !== null) classes.push(`text-[${figma.color}]`);
  if (figma.align !== 'left') classes.push(`text-${figma.align}`);
  if (figma.italic) classes.push('italic');
  if (figma.textCase === 'upper') classes.push('uppercase');
  if (figma.textCase === 'lower') classes.push('lowercase');
  if (figma.textCase === 'title') classes.push('capitalize');
  if (figma.decoration === 'underline') classes.push('underline');
  if (figma.decoration === 'strikethrough') classes.push('line-through');
  classes.push(...whitespace(figma));
  classes.push(...opacity(figma.opacity));
  // A string expression keeps every character JSX text would trim or collapse.
  return `${indent}<p className="${classes.join(' ')}">{${JSON.stringify(figma.characters)}}</p>`;
}

/**
 * Text that sizes its width to itself never wraps in Figma. Line breaks and
 * runs of spaces, which a ruler or aligned label depends on, are kept as
 * typed; HTML would collapse them.
 */
function whitespace(figma: FigmaText): string[] {
  const kept = /\n| {2}|^ | $/.test(figma.characters);
  if (figma.sizing?.width === 'hug') return [kept ? 'whitespace-pre' : 'whitespace-nowrap'];
  return kept ? ['whitespace-pre-wrap'] : [];
}

/** The family, then the generic kind it most likely is, for a family neither embedded nor installed. */
function fontStack(family: string): string {
  return `font-['${family.replace(/ /g, '_')}',${genericFamily(family)}]`;
}

function genericFamily(family: string): string {
  if (/mono|code/i.test(family)) return 'monospace';
  if (/serif/i.test(family) && !/sans/i.test(family)) return 'serif';
  return 'sans-serif';
}

function picture(figma: FigmaPicture, placement: string[], indent: string): string {
  const classes = ['block', ...placement, ...opacity(figma.opacity)];
  return `${indent}<img className="${classes.join(' ')}" src="canvas-asset:${figma.assetId}" alt="" />`;
}

function opacity(value: number): string[] {
  return value < 1 ? [`opacity-[${number(value)}]`] : [];
}

function layerComment(name: string): string | null {
  const label = name.replace(/\*\//g, '* /').replace(/\s+/g, ' ').trim();
  if (label === '' || DEFAULT_NAME.test(label)) return null;
  return `{/* ${label} */}`;
}

function px(value: number): string {
  return `${number(value)}px`;
}

function percent(position: number): string {
  return `${number(position * 100)}%`;
}

function number(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}
