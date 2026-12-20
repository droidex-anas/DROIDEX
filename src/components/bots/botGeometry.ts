import type { BotEyes, BotShape } from '@droidex/protocol';

/** SVG data from numbers, so coordinates read like the path or transform they draw. */
export function svg(strings: TemplateStringsArray, ...values: number[]): string {
  return strings.reduce((data, part, index) => data + String(values[index - 1]) + part);
}

// The six bodies from the Bots canvas: each a radius for every angle around
// the centre of a 48-unit grid.
const RADIUS: Record<BotShape, (angle: number) => number> = {
  bloom: (angle) => 19.2 + 1.5 * Math.cos(6 * angle),
  orb: () => 20,
  clover: (angle) => 18.4 + 2.4 * Math.cos(4 * angle + Math.PI),
  peak: (angle) => 18.4 + 2.2 * Math.cos(3 * angle + 1.5 * Math.PI),
  cloud: (angle) => 19 + 1.7 * Math.cos(5 * angle + Math.PI / 2),
  pebble: (angle) => 18.6 + 2.3 * Math.cos(2 * angle - 0.6) + 0.7 * Math.cos(3 * angle),
};

const OUTLINE_POINTS = 144;
const CENTRE = 24;

function outline(radius: (angle: number) => number): string {
  let path = '';
  for (let index = 0; index < OUTLINE_POINTS; index += 1) {
    const angle = (index / OUTLINE_POINTS) * Math.PI * 2;
    const r = radius(angle);
    const x = (CENTRE + r * Math.cos(angle)).toFixed(2);
    const y = (CENTRE + r * Math.sin(angle)).toFixed(2);
    path += (index === 0 ? 'M' : 'L') + x + ' ' + y;
  }
  return `${path}Z`;
}

const SHAPES = Object.keys(RADIUS) as BotShape[];

export const SILHOUETTE = Object.fromEntries(
  SHAPES.map((shape) => [shape, outline(RADIUS[shape])]),
) as Record<BotShape, string>;

/** Where the top of each head is, so hats and ears sit on it. */
export const HEAD_TOP = Object.fromEntries(
  SHAPES.map((shape) => [shape, CENTRE - RADIUS[shape](1.5 * Math.PI)]),
) as Record<BotShape, number>;

/** The eyes' height on the 48-unit grid. */
export const EYE_Y = 23;

/** Where each eye sits across the face. Wide eyes are set further apart. */
export function eyeCentres(eyes: BotEyes): [number, number] {
  return eyes === 'wide' ? [17.5, 30.5] : [19.5, 28.5];
}
