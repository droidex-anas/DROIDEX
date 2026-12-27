import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'jsonc-parser';
import { objectValue } from '../../values.js';
import { readConfig } from '../mcpConfig.js';
import { homeSkills, own, projectSkills, type HarnessSkills } from '../skillListing.js';
import { resolveDevinPath } from './DevinProvider.js';

/** The other tools whose skills Devin reads, by their key in its `read_config_from` setting. */
const IMPORTS = {
  claude: { home: '.claude', project: '.claude' },
  codex: { home: '.codex', project: '.codex' },
  copilot: { home: '.copilot', project: '.github' },
  cursor: { home: '.cursor', project: '.cursor' },
  kiro: { home: '.kiro', project: '.kiro' },
  windsurf: { home: '.codeium/windsurf', project: '.windsurf' },
};

export const devinSkills: HarnessSkills = {
  isInstalled: () => resolveDevinPath() !== undefined,
  // In each folder Devin's own skills hide shared ones of the same name. It
  // keeps every other copy, and tells them apart by where they are from.
  folders: (projects) => {
    const config = process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
    const user = importSettings(join(config, 'devin', 'config.json'));
    const imports = (settings: Record<string, unknown>) =>
      Object.entries(IMPORTS).flatMap(([key, folders]) =>
        settings[key] === false ? [] : [folders],
      );
    return [
      ...projects.flatMap((dir) => [
        [...own(projectSkills(dir, '.devin', '.cognition')), ...projectSkills(dir, '.agents')],
        ...imports({ ...user, ...importSettings(join(dir, '.devin', 'config.json')) }).map(
          ({ project }) => projectSkills(dir, project),
        ),
      ]),
      [
        ...own(['devin', 'cognition'].map((folder) => ({ path: join(config, folder, 'skills') }))),
        ...homeSkills('.agents'),
      ],
      ...imports(user).map(({ home }) => homeSkills(home)),
    ];
  },
  fixed: 'Devin has no setting to leave one skill out of a chat.',
};

const importSettings = (file: string) =>
  objectValue(readConfig(file, (text) => parse(text) as unknown).read_config_from) ?? {};
