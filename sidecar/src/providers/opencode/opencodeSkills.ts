import { homedir } from 'node:os';
import { join } from 'node:path';
import { homeSkills, own, projectSkills, type HarnessSkills } from '../skillListing.js';
import { resolveOpenCodePath } from './opencodeExecutable.js';

export const openCodeSkills: HarnessSkills = {
  isInstalled: () => resolveOpenCodePath() !== undefined,
  folders: (projects) => {
    const config = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'opencode');
    const inProjects = (folder: string) => projects.flatMap((dir) => projectSkills(dir, folder));
    return [
      [
        ...own([
          ...projects.flatMap((dir) => [
            ...projectSkills(dir, '.opencode'),
            { path: join(dir, '.opencode', 'skill'), project: dir },
          ]),
          { path: join(config, 'skills') },
          { path: join(config, 'skill') },
        ]),
        ...inProjects('.agents'),
        ...homeSkills('.agents'),
        ...inProjects('.claude'),
        ...homeSkills('.claude'),
      ],
    ];
  },
  readsNested: true,
};
