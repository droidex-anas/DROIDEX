import { HARNESSES } from '@droidex/protocol';
import { resolveHarnessCli } from '../../Environment.js';
import { homeSkills, own, projectSkills, type HarnessSkills } from '../skillListing.js';

export const antigravitySkills: HarnessSkills = {
  isInstalled: () => resolveHarnessCli(HARNESSES.antigravity.cli) !== undefined,
  folders: (projects) => [
    [
      ...projects.flatMap((dir) => projectSkills(dir, '.agents')),
      ...own(homeSkills('.gemini/antigravity-cli', '.gemini', '.gemini/config')),
      ...homeSkills('.agents'),
    ],
  ],
  fixed: 'Antigravity has no setting to leave one skill out of a chat.',
};
