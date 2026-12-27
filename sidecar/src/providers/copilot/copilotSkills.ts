import { HARNESSES } from '@droidex/protocol';
import { resolveHarnessCli } from '../../Environment.js';
import { homeSkills, own, projectSkills, type HarnessSkills } from '../skillListing.js';

export const copilotSkills: HarnessSkills = {
  isInstalled: () => resolveHarnessCli(HARNESSES.copilot.cli) !== undefined,
  folders: (projects) => [
    [
      ...projects.flatMap((dir) => [
        ...own(projectSkills(dir, '.github')),
        ...projectSkills(dir, '.agents', '.claude'),
      ]),
      ...own(homeSkills('.copilot')),
      ...homeSkills('.agents'),
    ],
  ],
  fixed: 'Turn it off for every chat with `copilot skill disable`.',
};
