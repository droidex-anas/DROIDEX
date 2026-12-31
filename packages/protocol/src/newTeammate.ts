import { randomLook } from './bots.js';
import type { Teammate } from './teammates.js';

/** What one starts from, until it has a name. */
export function newTeammate(): Teammate {
  return {
    id: crypto.randomUUID(),
    name: '',
    look: randomLook(),
    about: '',
    instructions: '',
    ai: { use: 'auto' },
    autonomy: 'high',
    answersTo: 'agent',
  };
}
