import { join } from 'node:path';
import { homeSkills, own, projectSkills, type HarnessSkills } from '../skillListing.js';
import { resolveCodexPath } from './codexExecutable.js';
import { codexHome } from './codexHarnessProcesses.js';

export const codexSkills: HarnessSkills = {
  isInstalled: () => resolveCodexPath() !== undefined,
  // Codex offers the model every copy of a name.
  folders: (projects) =>
    [
      ...projects.flatMap((dir) => [
        ...projectSkills(dir, '.agents'),
        ...own(projectSkills(dir, '.codex')),
      ]),
      ...homeSkills('.agents'),
      ...own([{ path: join(codexHome(), 'skills') }]),
    ].map((folder) => [folder]),
  readsNested: true,
};
