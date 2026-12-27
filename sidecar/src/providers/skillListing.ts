import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/** A folder of skills: `<path>/<skill>/SKILL.md`. */
export interface SkillFolder {
  path: string;
  /** The project folder it is in. Absent in the home folder. */
  project?: string;
  /** It is this harness's own, not one it reads because others use it. */
  own?: true;
}

/**
 * All DROIDEX needs to know of a harness to list its skills and switch them.
 * `skillHarnesses` holds one for every harness; nothing else tells them apart.
 *
 * A harness DROIDEX can start without a skill opens each chat without
 * `skillSwitches.offFor(kind, cwd)`. One it cannot says why in `fixed`.
 */
export interface HarnessSkills {
  isInstalled: () => boolean;
  /**
   * The folders its chats read, given the project folders from the chat's own
   * up to its repository's root. It loads one skill of a name from each group:
   * the first it finds, in this order.
   */
  folders: (projects: readonly string[]) => SkillFolder[][];
  /** It also finds skills in folders inside these. */
  readsNested?: true;
  /** It knows a skill by the name of its folder, not the `name` in its SKILL.md. */
  namedByFolder?: true;
  /** The skills switched off in the harness's own settings, for every chat. */
  off?: () => readonly string[];
  /** Why DROIDEX cannot start its chats without one skill. */
  fixed?: string;
}

/** Where the Agent Skills standard keeps the user's skills, for any harness to read. */
export const sharedSkillsFolder = () => join(homedir(), '.agents', 'skills');

const skillsIn = (base: string, folder: string) => join(base, ...folder.split('/'), 'skills');

/** The skills of these folders in the home folder, such as `.agents`. */
export const homeSkills = (...folders: string[]): SkillFolder[] =>
  folders.map((folder) => ({ path: skillsIn(homedir(), folder) }));

export const projectSkills = (project: string, ...folders: string[]): SkillFolder[] =>
  folders.map((folder) => ({ path: skillsIn(project, folder), project }));

export const own = (folders: SkillFolder[]): SkillFolder[] =>
  folders.map((folder) => ({ ...folder, own: true }));

/** The skill names a settings file lists. One that cannot be read switches nothing off. */
export function namesIn(read: () => unknown): string[] {
  try {
    const names = read();
    return Array.isArray(names) ? names.filter((name) => typeof name === 'string') : [];
  } catch {
    return [];
  }
}

/** The chat's folder and those above it in its repository, nearest first. */
export function skillProjects(cwd: string): string[] {
  const start = resolve(cwd);
  const dirs: string[] = [];
  for (let dir = start; dir !== homedir(); dir = dirname(dir)) {
    dirs.push(dir);
    if (existsSync(join(dir, '.git'))) return dirs;
    if (dirname(dir) === dir) break;
  }
  return start === homedir() ? [] : [start];
}
