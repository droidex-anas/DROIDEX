import { homedir } from 'node:os';
import { join } from 'node:path';
import { HARNESSES } from '@droidex/protocol';
import { parse } from 'smol-toml';
import { resolveHarnessCli } from '../../Environment.js';
import { objectValue } from '../../values.js';
import { readConfig } from '../mcpConfig.js';
import { homeSkills, namesIn, own, projectSkills, type HarnessSkills } from '../skillListing.js';

const grokHome = () => process.env.GROK_HOME ?? join(homedir(), '.grok');
const SHARED = ['.agents', '.claude', '.cursor'];

export const grokSkills: HarnessSkills = {
  isInstalled: () => resolveHarnessCli(HARNESSES.grok.cli) !== undefined,
  folders: (projects) => [
    [
      ...projects.flatMap((dir) => [
        ...own(projectSkills(dir, '.grok')),
        ...projectSkills(dir, ...SHARED),
      ]),
      ...own([{ path: join(grokHome(), 'skills') }]),
      ...homeSkills(...SHARED),
    ],
  ],
  readsNested: true,
  off: () =>
    namesIn(() => objectValue(readConfig(join(grokHome(), 'config.toml'), parse).skills)?.disabled),
  fixed: 'Turn it off for every chat with `disabled` under `[skills]` in Grok Build’s settings.',
};
