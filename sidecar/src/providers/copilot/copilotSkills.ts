import { homedir } from 'node:os';
import { join } from 'node:path';
import { HARNESSES } from '@droidex/protocol';
import { resolveHarnessCli } from '../../Environment.js';
import { readConfig } from '../mcpConfig.js';
import { homeSkills, namesIn, own, projectSkills, type HarnessSkills } from '../skillListing.js';

const copilotHome = () => process.env.COPILOT_HOME ?? join(homedir(), '.copilot');

export const copilotSkills: HarnessSkills = {
  isInstalled: () => resolveHarnessCli(HARNESSES.copilot.cli) !== undefined,
  folders: (projects) => [
    [
      ...projects.flatMap((dir) => [
        ...own(projectSkills(dir, '.github')),
        ...projectSkills(dir, '.agents', '.claude'),
      ]),
      ...own([{ path: join(copilotHome(), 'skills') }]),
      ...homeSkills('.agents'),
    ],
  ],
  off: () => namesIn(() => readConfig(join(copilotHome(), 'settings.json')).disabledSkills),
  fixed: 'Turn it off for every chat with `copilot skill disable`.',
};
