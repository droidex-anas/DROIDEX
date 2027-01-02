import { existsSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { isToBot } from '@droidex/protocol';
import { droidexHistoryDir, droidexUserDataDir } from '../droidexPaths.js';
import { canonicalPath, pathWithin } from '../filesystemPaths.js';
import { repositoryRoot } from '../gitWorktrees.js';
import { repositoryHome } from '../repositoryHome.js';
import { isPathInside } from '../usage/isPathInside.js';
import type { BotRecord } from './botStore.js';

// The folders a child may work in, each named by its canonical path.

/** Holds Bot's own folder, named after it. */
export const botFolder = () => canonicalPath(join(droidexUserDataDir(), 'bot', 'home'));

/** The user has to let Bot work in this folder, by answering a card or in Customize. */
export class FolderGrantError extends Error {
  constructor(readonly folder: string) {
    super(`The user has not let you work in ${folder}.`);
  }
}

/** Whether the folder is for passing work or Bot's own, and so holds none of the user's files. */
export function isScratchFolder(folder: string): boolean {
  return [canonicalPath(tmpdir()), canonicalPath('/tmp'), botFolder()].some((parent) =>
    isPathInside(parent, folder),
  );
}

/** Whether the user wrote this very folder to Bot, so that a card would only ask what they said. */
export function isNamedByUser({ conversation }: Readonly<BotRecord>, folder: string): boolean {
  const home = homedir();
  const paths = [folder, ...(isPathInside(home, folder) ? [`~${folder.slice(home.length)}`] : [])];
  const isWhole = (rest: string) => !/^(?:[\w-]|[./]+[\w-])/.test(rest);
  return conversation.some(
    (message) =>
      isToBot(message) &&
      message.delivery !== 'cancelled' &&
      paths.some((path) => message.text.split(path).slice(1).some(isWhole)),
  );
}

/** Whether the folder is a Git checkout or a plain one. Throws when no child may work in it. */
export async function folderKind(folder: string): Promise<'checkout' | 'plain'> {
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory())
    throw new Error(`There is no folder ${folder}.`);
  const holdsOurData = [droidexUserDataDir(), droidexHistoryDir()]
    .map((path) => canonicalPath(path))
    .some((data) => pathWithin(folder, data) || pathWithin(data, folder));
  if (holdsOurData && !isPathInside(botFolder(), folder))
    throw new Error(
      `${folder} holds DROIDEX's own data, so no agent may work anywhere in it. Choose another folder.`,
    );
  // Read from the disk: Git gives the same empty answer when it is slow or refuses the folder.
  if (repositoryHome(folder) === folder && !existsSync(join(folder, '.git'))) return 'plain';
  const root = await repositoryRoot(folder);
  if (root === folder) return 'checkout';
  throw new Error(
    root
      ? `${folder} is inside the Git repository ${root}. Choose that folder instead.`
      : `Git could not read the repository that ${folder} is in.`,
  );
}
