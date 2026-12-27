import { homedir } from 'node:os';
import { join } from 'node:path';
import { HARNESSES } from '@droidex/protocol';
import { resolveHarnessCli } from '../../Environment.js';
import { homeSkills, own, projectSkills, type HarnessSkills } from '../skillListing.js';

const SHARED = ['.agents', '.claude', '.cursor'];

export const grokSkills: HarnessSkills = {
  isInstalled: () => resolveHarnessCli(HARNESSES.grok.cli) !== undefined,
  folders: (projects) => [
    [
      ...projects.flatMap((dir) => [
        ...own(projectSkills(dir, '.grok')),
        ...projectSkills(dir, ...SHARED),
      ]),
      ...own([{ path: join(process.env.GROK_HOME ?? join(homedir(), '.grok'), 'skills') }]),
      ...homeSkills(...SHARED),
    ],
  ],
  readsNested: true,
  fixed: 'Turn it off for every chat with `disabled` under `[skills]` in Grok Build’s settings.',
};
