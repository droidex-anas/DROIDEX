import { homedir } from 'node:os';
import { join } from 'node:path';
import { own, projectSkills, type HarnessSkills } from '../skillListing.js';
import { resolveClaudePath } from './claudeExecutable.js';

export const claudeSkills: HarnessSkills = {
  isInstalled: () => resolveClaudePath() !== undefined,
  folders: (projects) => [
    own([
      { path: join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'skills') },
      ...projects.flatMap((dir) => projectSkills(dir, '.claude')),
    ]),
  ],
  namedByFolder: true,
};
