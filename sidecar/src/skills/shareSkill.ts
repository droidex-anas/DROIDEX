import { cp, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, rmdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { homeRelative } from '../providers/mcpListing.js';
import { sharedSkillsFolder } from '../providers/skillListing.js';
import { isPathInside } from '../usage/isPathInside.js';
import { copyIdOf, folderIdentity, isPlainName, type FoundSkill } from './readSkills.js';

/** Copies the skill listed at this path to `~/.agents/skills/<name>`, where it replaces nothing. */
export async function shareSkill(
  skills: readonly FoundSkill[],
  path: string,
  copyId: string,
): Promise<void> {
  // Only a skill DROIDEX found itself is copied, never any folder a page names.
  const source = skills
    .flatMap(({ name, copies }) => copies.map((copy) => ({ name, copies, ...copy })))
    .find(({ places }) => [...places.values()].some((place) => place.path === path));
  if (!source || copyIdOf(source.skill) !== copyId) throw new Error(CHANGED);
  const { name, skill } = source;
  if (!isPlainName(name) || name.includes(':'))
    throw new Error(`“${name}” cannot be a folder’s name, so it was not copied.`);
  if (source.copies.some(({ places }) => [...places.values()].some(isInShared))) throw taken(name);

  const shared = await ownSharedFolder();
  // Beside the target, so the finished copy arrives in one step.
  const staging = await mkdtemp(join(shared, '.copy-'));
  try {
    const copy = join(staging, name);
    await cp(skill.realPath, copy, { recursive: true, verbatimSymlinks: true });
    // A folder or link put in its place since it was found would have been copied instead.
    const isSame =
      (await realpath(skill.realPath)) === skill.realPath &&
      (await folderIdentity(skill.realPath)) === skill.identity;
    if (!isSame) throw new Error(CHANGED);
    await requireOwnLinks(copy);
    await publish(copy, join(await ownSharedFolder(), name));
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

const CHANGED =
  'This skill changed after it was listed, so it was not copied. Check it and try again.';

const isInShared = ({ scope }: { scope: string }) => scope === 'shared';

const taken = (name: string) =>
  new Error(
    `${homeRelative(sharedSkillsFolder())} already has a skill named “${name}”. Nothing was copied or replaced.`,
  );

/** The shared folder, made if it is not there. A link in its place would put the copy elsewhere. */
async function ownSharedFolder(): Promise<string> {
  const shared = sharedSkillsFolder();
  await mkdir(homedir(), { recursive: true });
  for (const folder of [dirname(shared), shared]) {
    await mkdir(folder).catch(ignore('EEXIST'));
    if (!(await lstat(folder)).isDirectory())
      throw new Error(`${homeRelative(folder)} is not a folder of its own, so nothing was copied.`);
  }
  return shared;
}

/** Moves the finished copy to a name nothing has, even one taken a moment ago. */
async function publish(copy: string, target: string): Promise<void> {
  // Windows never renames over a folder. Elsewhere only an empty one gives way, so
  // the name is claimed with one of ours, and a rename onto anything else fails.
  const claims = process.platform !== 'win32';
  try {
    if (claims) await mkdir(target);
  } catch (error) {
    throw codeOf(error) === 'EEXIST' ? taken(basename(target)) : error;
  }
  try {
    await rename(copy, target);
  } catch (error) {
    // Removes only an empty folder, so never one that something was put in.
    if (claims) await rmdir(target).catch(() => undefined);
    const isTaken = ['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EPERM'].includes(codeOf(error) ?? '');
    throw isTaken ? taken(basename(target)) : error;
  }
}

const codeOf = (error: unknown) =>
  error instanceof Error && 'code' in error ? String(error.code) : undefined;

const ignore = (code: string) => (error: unknown) => {
  if (codeOf(error) !== code) throw error;
};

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
