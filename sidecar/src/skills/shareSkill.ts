import { cp, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { homeRelative } from '../providers/mcpListing.js';
import { sharedSkillsFolder } from '../providers/skillListing.js';
import { isPathInside } from '../usage/isPathInside.js';
import { isPlainName, type FoundSkill } from './readSkills.js';

/** Copies the skill found at this path to `~/.agents/skills/<name>`, where it replaces nothing. */
export async function shareSkill(skills: readonly FoundSkill[], path: string): Promise<void> {
  // Only a skill DROIDEX found itself is copied, never any folder a page names.
  const placed = skills.flatMap(({ name, copies }) =>
    copies.flatMap((copy) =>
      [...copy.places].map(([folder, { place }]) => ({ name, copies, folder, place })),
    ),
  );
  const source = placed.find(({ place }) => place.path === path);
  if (!source) throw new Error('This skill has moved. Refresh and try again.');
  const { name } = source;
  if (!isPlainName(name) || name.includes(':'))
    throw new Error(`“${name}” cannot be a folder’s name, so it was not copied.`);
  const shared = sharedSkillsFolder();
  const target = join(shared, name);
  const isShared = source.copies.some(({ places }) =>
    [...places.values()].some(({ place }) => place.scope === 'shared'),
  );
  const taken = new Error(
    `${homeRelative(shared)} already has a skill named “${name}”. Nothing was copied or replaced.`,
  );
  if (isShared || (await exists(target))) throw taken;

  await mkdir(shared, { recursive: true });
  // Beside the target, so the finished copy arrives in one step.
  const staging = await mkdtemp(join(shared, '.copy-'));
  try {
    const copy = join(staging, name);
    await cp(await realpath(source.folder), copy, { recursive: true, verbatimSymlinks: true });
    await requireOwnLinks(copy);
    // Renaming over an empty folder succeeds, so look again right before it.
    if (await exists(target)) throw taken;
    await rename(copy, target);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    (error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
      throw error;
    },
  );

/** A link out of the skill would share a file of the user's, or break when its source moves. */
async function requireOwnLinks(copy: string): Promise<void> {
  const root = await realpath(copy);
  const entries = await readdir(copy, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isSymbolicLink()) continue;
    const target = await realpath(join(entry.parentPath, entry.name)).catch(() => undefined);
    if (!target || !isPathInside(root, target))
      throw new Error(
        `This skill links to a file outside its folder (${entry.name}), so it was not copied.`,
      );
  }
}
