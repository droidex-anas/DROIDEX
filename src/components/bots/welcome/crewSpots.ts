// Where the agents stand, in drawn px from the middle of the scene's top edge.

import type { StageLayout } from './welcomeLayout';

/** On both sides: the nearest a step in front of the bot, the furthest a step behind. */
const AROUND = [
  { x: -404, y: -58 },
  { x: -256, y: -6 },
  { x: -112, y: 22 },
  { x: 144, y: 14 },
  { x: 312, y: -26 },
];
const FURTHEST = -AROUND[0].x;
/** The three that can run the bot line up to its left, the last one touching it. */
const IN_LINE = [-404, -284, -156];
/** The rest stand back on the other side. */
const STANDING_BACK = [236, 322];

export interface Spot {
  x: number;
  y: number;
  scale: number;
  opacity: number;
}

/** Which way an agent stands from the bot, from -1 on the far left to 1 on the far right. */
export function sideOf(index: number): number {
  return AROUND[index].x / FURTHEST;
}

/** Around the bot, or on the way there. `reach` is welcomeLayout's, here and below. */
export function spotAround(index: number, here: boolean, reach: number): Spot {
  const { y } = AROUND[index];
  const x = AROUND[index].x * reach;
  return here ? { x, y, scale: 1, opacity: 1 } : { x: x * 1.2, y: y - 40, scale: 1, opacity: 0 };
}

/** While the bot picks what to think with: the `chosen` one walks up to its side. */
export function spotThinking(
  index: number,
  chosen: number,
  { feet, reach }: Pick<StageLayout, 'feet' | 'reach'>,
): Spot {
  if (index >= IN_LINE.length) {
    const back = index - IN_LINE.length;
    return { x: STANDING_BACK[back] * reach, y: -feet - 72 - back * 8, scale: 0.5, opacity: 0.35 };
  }
  const beside = IN_LINE.length - 1;
  let place = index;
  if (index === chosen) place = beside;
  else if (chosen !== -1 && index > chosen) place = index - 1;
  // Their names end on the bot's own ground.
  return {
    x: IN_LINE[place] * reach,
    y: -feet - 98,
    scale: index === chosen ? 1 : 0.75,
    opacity: 1,
  };
}

/** In a phone's list, where they come up one after another. */
export function spotListed(here: boolean): Spot {
  return { x: 0, y: here ? 0 : 8, scale: 1, opacity: here ? 1 : 0 };
}

export function spotAway(index: number, feet: number): Spot {
  return { x: AROUND[index].x, y: -feet, scale: 0.5, opacity: 0 };
}
