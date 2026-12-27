import type { ProviderKind } from './harnesses.js';

/** Shared is `~/.agents/skills`, user any other folder in the home folder. */
export type SkillScope = 'shared' | 'user' | 'project';

/** A folder a skill was found in. */
export interface SkillPlace {
  /** With `~` for the home folder. It also names the skill to copy. */
  path: string;
  scope: SkillScope;
  /** Whose folder it is, where it is one harness's own. */
  owner?: ProviderKind;
}

/** One skill on disk. It has several places where some of them are links to it. */
export interface SkillCopy {
  /** Changes when another skill takes its place, so a copy is made only of what was listed. */
  id: string;
  places: SkillPlace[];
}

export interface SkillLoad {
  harness: ProviderKind;
  /** The place it finds each copy it uses, one of the copy's `places`. */
  from: string[];
  /** DROIDEX's chats get it, unless the harness has its own reason to leave it out. */
  enabled: boolean;
  /** Why it has no switch here. */
  fixed?: string;
}

/** Every copy of the skill with this name. Harnesses tell skills apart by name, and so do the switches. */
export interface SkillEntry {
  name: string;
  description: string;
  copies: SkillCopy[];
  /** The copies' SKILL.md files are not all the same. */
  differs: boolean;
  /** The harnesses that find it. */
  loads: SkillLoad[];
}

export interface SkillCatalog {
  skills: SkillEntry[];
  /** The installed harnesses, and whether each reads the shared folder. */
  harnesses: { harness: ProviderKind; readsShared: boolean }[];
}
