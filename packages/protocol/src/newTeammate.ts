import { BOT_HUES, randomLook, rerollPart } from './bots.js';
import type { Teammate } from './teammates.js';

/** Starts with the name it has now, because its folder is called this for good. */
export const teammateId = (name: string): string => `${name}-${crypto.randomUUID().slice(0, 8)}`;

/** What one starts from, until it has a name. Its colour is one nobody on the team has, while there is one. */
export function newTeammate(team: readonly Teammate[] = []): Teammate {
  const taken = new Set(team.map((teammate) => teammate.look.hue));
  let look = randomLook();
  while (taken.size < BOT_HUES.length && taken.has(look.hue)) look = rerollPart(look, 'hue');
  return {
    id: crypto.randomUUID(),
    name: '',
    look,
    about: '',
    instructions: '',
    ai: { use: 'auto' },
    autonomy: 'high',
  };
}
