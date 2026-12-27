import { isAbsolute } from 'node:path';
import { resolveDroidPath, resolveOnPathSync } from '../../Environment.js';
import { homeSkills, own, projectSkills, type HarnessSkills } from '../skillListing.js';

export const droidSkills: HarnessSkills = {
  isInstalled: () => {
    const path = resolveDroidPath();
    return isAbsolute(path) || resolveOnPathSync(path) !== undefined;
  },
  folders: (projects) => [
    [
      ...projects.flatMap((dir) => [
        ...own(projectSkills(dir, '.factory')),
        ...projectSkills(dir, '.agents', '.agent'),
      ]),
      ...own(homeSkills('.factory')),
      ...homeSkills('.agents', '.agent'),
    ],
  ],
  readsNested: true,
};
