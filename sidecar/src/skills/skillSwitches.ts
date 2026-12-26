import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PROVIDER_KINDS, type ProviderKind } from '@droidex/protocol';
import { z } from 'zod';

import { droidexUserDataDir } from '../droidexPaths.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import { isPathInside } from '../usage/isPathInside.js';

const storeSchema = z.object({
  off: z.array(
    z.object({
      harness: z.enum(PROVIDER_KINDS),
      /** What the harness calls the skill. */
      name: z.string().min(1),
      /** Off only in this folder, for a skill only its chats have. */
      project: z.string().optional(),
    }),
  ),
});

export type SwitchedOffSkill = z.infer<typeof storeSchema>['off'][number];

/**
 * Which skills DROIDEX's chats go without. Everything is on until it is
 * switched off here, and each harness is told per chat: its own settings are
 * never written.
 */
class SkillSwitches {
  private entries?: SwitchedOffSkill[];
  private writes: Promise<void> = Promise.resolve();

  /** The skills a chat of this harness in this folder is opened without. */
  offFor(harness: ProviderKind, cwd: string | undefined): string[] {
    const off = this.load().filter((entry) => entry.harness === harness && reaches(entry, cwd));
    return [...new Set(off.map(({ name }) => name))];
  }

  async set(skills: readonly SwitchedOffSkill[], enabled: boolean, cwd: string | undefined) {
    const write = this.writes.then(() => this.save(skills, enabled, cwd));
    this.writes = write.catch(() => undefined);
    await write;
  }

  private async save(
    skills: readonly SwitchedOffSkill[],
    enabled: boolean,
    cwd: string | undefined,
  ): Promise<void> {
    const rest = this.load().filter(
      (entry) =>
        !skills.some(({ harness, name }) => entry.harness === harness && entry.name === name) ||
        !reaches(entry, cwd),
    );
    const next = enabled ? rest : [...rest, ...skills];
    await writeFileAtomically(storePath(), JSON.stringify({ off: next }, null, 2));
    // Only what is on disk takes effect, so a failed save changes nothing.
    this.entries = next;
  }

  private load(): SwitchedOffSkill[] {
    if (this.entries) return this.entries;
    let entries: SwitchedOffSkill[] = [];
    try {
      entries = storeSchema.parse(JSON.parse(readFileSync(storePath(), 'utf8'))).off;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
        console.warn('Could not read which skills are off; all of them are on:', error);
    }
    this.entries = entries;
    return entries;
  }
}

function reaches({ project }: SwitchedOffSkill, cwd: string | undefined): boolean {
  if (project === undefined) return true;
  if (!cwd) return false;
  const folder = resolve(cwd);
  return folder === project || isPathInside(project, folder);
}

const storePath = () => join(droidexUserDataDir(), 'skill-switches.json');

export const skillSwitches = new SkillSwitches();
