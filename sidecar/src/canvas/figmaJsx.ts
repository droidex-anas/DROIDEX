// A Figma frame drawn as the design's own JSX: auto layout becomes flex, other
// frames place their children absolutely, and every value is a Tailwind class
// so an agent can move it onto the design system's tokens. figmaSchema already
// checked colours and font names to characters an arbitrary value can carry.

import type {
  FigmaAutoLayout,
  FigmaBox,
  FigmaFill,
  FigmaNode,
  FigmaPicture,
  FigmaText,
} from '@droidex/protocol';
import { canvasError } from './canvasError.js';
import { CANVAS_LIMITS } from './schema.js';

// Figma's default layer names say nothing an agent can use.
const DEFAULT_NAME =
  /^(?:frame|group|rectangle|ellipse|vector|line|polygon|star|text|union|subtract|intersect|exclude|image|auto layout)(?: \d+)?$/i;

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
  const rootClasses = [`w-[${px(root.width)}]`, `h-[${px(root.height)}]`];
  const body = box(root, rootClasses, '    ');
  const mainTsx = `// Imported from Figma: ${link.replace(/[\r\n\u2028\u2029]/g, '')}\nexport default function Design() {\n  return (\n${body}\n  );\n}\n`;
  if (Buffer.byteLength(mainTsx, 'utf8') > CANVAS_LIMITS.maxFileBytes)
    throw canvasError(
      'invalid_input',
      'This Figma frame is too large to draw as one design. Import a smaller frame.',
    );
  return mainTsx;
}

function node(
  child: FigmaNode,
  parent: FigmaAutoLayout | null,
  indent: string,
  overlap = '',
): string {
  const placement = overlap === '' ? placed(child, parent) : [...placed(child, parent), overlap];
  if (child.kind === 'box') return box(child, placement, indent);
  if (child.kind === 'text') return text(child, placement, indent);
  return picture(child, placement, indent);
}

/** Where a child sits: absolutely in a plain frame, or by its sizing in an auto layout. */
function placed(child: FigmaNode, parent: FigmaAutoLayout | null): string[] {
  if (parent === null || child.absolute) {
    const classes = ['absolute', `left-[${px(child.x)}]`, `top-[${px(child.y)}]`];
    classes.push(`w-[${px(child.width)}]`);
    // Text keeps its width so it wraps where Figma wrapped it, and grows down.
    if (child.kind !== 'text') classes.push(`h-[${px(child.height)}]`);
    return classes;
  }
  const sizing = child.sizing ?? { width: 'fixed', height: 'fixed' };
  const row = parent.direction === 'row';
  const width = { sizing: sizing.width, size: `w-[${px(child.width)}]` };
  const height = { sizing: sizing.height, size: `h-[${px(child.height)}]` };
  const [main, cross] = row ? [width, height] : [height, width];
  const classes: string[] = [];
  if (main.sizing === 'fill') classes.push('flex-1', row ? 'min-w-0' : 'min-h-0');
  else classes.push('shrink-0');
  if (main.sizing === 'fixed') classes.push(main.size);
  if (cross.sizing === 'fill') classes.push('self-stretch');
  if (cross.sizing === 'fixed') classes.push(cross.size);
  // Figma never wraps a text that hugs its width.
  if (child.kind === 'text' && sizing.width === 'hug')
    classes.push(child.characters.includes('\n') ? 'whitespace-pre' : 'whitespace-nowrap');
  return classes;
}

function box(figma: FigmaBox, placement: string[], indent: string): string {
  const classes = [...placement];
  const images = figma.fills.filter((fill) => fill.kind === 'image');
  const positionsChildren =
    figma.layout === null || images.length > 0 || figma.children.some((child) => child.absolute);
  if (positionsChildren && !classes.includes('absolute')) classes.push('relative');
  if (images.length > 0) classes.push('isolate');
  if (figma.layout) classes.push(...autoLayout(figma.layout));
  classes.push(...background(figma.fills));
  classes.push(...corners(figma.radius));
  const shadows = shadowList(figma);
  if (shadows.length > 0) classes.push(`shadow-[${shadows.join(',')}]`);
  if (figma.clips) classes.push('overflow-hidden');
  classes.push(...opacity(figma.opacity));

  const inner = `${indent}  `;
  const children = [
    ...images.map((fill) => imageFill(fill, inner)),
    ...figma.children.map((child) => {
      const drawn = node(child, figma.layout, inner, overlap(figma, child));
      const label = child.kind === 'text' ? null : layerComment(child.name);
      return label === null ? drawn : `${inner}${label}\n${drawn}`;
    }),
  ];
  const open = `${indent}<div className="${classes.join(' ')}"`;
  if (children.length === 0) return `${open} />`;
  return `${open}>\n${children.join('\n')}\n${indent}</div>`;
}

function autoLayout(layout: FigmaAutoLayout): string[] {
  const classes = ['flex'];
  if (layout.direction === 'column') classes.push('flex-col');
  if (layout.wrap) classes.push('flex-wrap');
  if (layout.gap > 0) classes.push(`gap-[${px(layout.gap)}]`);
  classes.push(...padding(layout.padding));
  classes.push(layout.justify === 'between' ? 'justify-between' : `justify-${layout.justify}`);
  classes.push(`items-${layout.align}`);
  return classes;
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
  classes.push(`font-['${figma.fontFamily.replace(/ /g, '_')}']`);
  classes.push(`text-[${px(figma.fontSize)}]`);
  classes.push(WEIGHTS[Math.min(900, Math.max(100, Math.round(figma.fontWeight / 100) * 100))]);
  if (figma.lineHeight !== null) classes.push(`leading-[${px(figma.lineHeight)}]`);
  if (figma.letterSpacing !== 0) classes.push(`tracking-[${px(figma.letterSpacing)}]`);
  if (figma.color !== null) classes.push(`text-[${figma.color}]`);
  if (figma.align !== 'left') classes.push(`text-${figma.align}`);
  if (figma.italic) classes.push('italic');
  if (figma.textCase === 'upper') classes.push('uppercase');
  if (figma.textCase === 'lower') classes.push('lowercase');
  if (figma.textCase === 'title') classes.push('capitalize');
  if (figma.decoration === 'underline') classes.push('underline');
  if (figma.decoration === 'strikethrough') classes.push('line-through');
  if (figma.characters.includes('\n') && !classes.some((name) => name.startsWith('whitespace-')))
    classes.push('whitespace-pre-wrap');
  classes.push(...opacity(figma.opacity));
  // A string expression keeps every character JSX text would trim or collapse.
  return `${indent}<p className="${classes.join(' ')}">{${JSON.stringify(figma.characters)}}</p>`;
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
