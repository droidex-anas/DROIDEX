import type { BotEyes } from '@droidex/protocol';

/** SVG data from numbers, so coordinates read like the path or transform they draw. */
export function svg(strings: TemplateStringsArray, ...values: number[]): string {
  return strings.reduce((data, part, index) => data + String(values[index - 1]) + part);
}

/** The eyes' height on the 48-unit grid. */
export const EYE_Y = 23;

/** Where each eye sits across the face. Wide eyes are set further apart. */
export function eyeCentres(eyes: BotEyes): [number, number] {
  return eyes === 'wide' ? [17.5, 30.5] : [19.5, 28.5];
}

/** Beads grow as the bot shrinks, or its look would be the first thing lost. */
export function beadScale(size: number): number {
  return 1 + 0.2 * Math.min(1, Math.max(0, (48 - size) / 24));
}
