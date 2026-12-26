import type { ProviderKind } from './providers.js';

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
  places: SkillPlace[];
  /** The harnesses whose chats load this copy. */
  usedBy: ProviderKind[];
}

export interface SkillLoad {
  harness: ProviderKind;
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
  /** The harnesses whose chats load it. */
  loads: SkillLoad[];
}

export interface SkillCatalog {
  skills: SkillEntry[];
  /** The installed harnesses, and whether each reads the shared folder. */
  harnesses: { harness: ProviderKind; readsShared: boolean }[];
}
