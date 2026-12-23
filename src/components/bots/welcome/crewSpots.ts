// Where the agents stand, in drawn px from the middle of the scene's top edge.

/** An agent's tile, at full size. */
export const TILE = 64;
/** How far down a branch ends, with its agent's tile, at half size, around that point. */
export const BRANCH_Y = 54;
const BRANCH_GAP = 150;
/** Three on each side: the nearest a step in front of the bot, the furthest a step behind. */
const AROUND = [
  { x: -404, y: -58 },
  { x: -256, y: -6 },
  { x: -112, y: 22 },
  { x: 112, y: 22 },
  { x: 256, y: -6 },
  { x: 404, y: -58 },
];
const FURTHEST = AROUND[AROUND.length - 1].x;
/** The three that can run the bot line up to its left, the last one touching it. */
const IN_LINE = [-404, -284, -156];
/** The rest stand back on the other side. */
const STANDING_BACK = [236, 322, 400];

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

/** Side by side under `main`, however many there are, centred on the bot. */
export function branchX(at: number, count: number): number {
  return (at - (count - 1) / 2) * BRANCH_GAP;
}

/** Around the bot, or on the way there. */
export function spotAround(index: number, here: boolean): Spot {
  const { x, y } = AROUND[index];
  return here ? { x, y, scale: 1, opacity: 1 } : { x: x * 1.2, y: y - 40, scale: 1, opacity: 0 };
}

/** While the bot picks what to think with: the `chosen` one walks up to its side. */
export function spotThinking(index: number, chosen: number, feet: number): Spot {
  if (index >= IN_LINE.length) {
    const back = index - IN_LINE.length;
    return { x: STANDING_BACK[back], y: -feet - 72 - back * 8, scale: 0.5, opacity: 0.35 };
  }
  const beside = IN_LINE.length - 1;
  let place = index;
  if (index === chosen) place = beside;
  else if (chosen !== -1 && index > chosen) place = index - 1;
  // Their names end on the bot's own ground.
  return { x: IN_LINE[place], y: -feet - 98, scale: index === chosen ? 1 : 0.75, opacity: 1 };
}

/** Each out on its branch: `at` counts those on the team; -1 is not on it. */
export function spotOnBranch(index: number, at: number, count: number, feet: number): Spot {
  if (at === -1) return spotAway(index, feet);
  return { x: branchX(at, count), y: BRANCH_Y - TILE / 2, scale: 0.5, opacity: 1 };
}

export function spotAway(index: number, feet: number): Spot {
  return { x: AROUND[index].x, y: -feet, scale: 0.5, opacity: 0 };
}
