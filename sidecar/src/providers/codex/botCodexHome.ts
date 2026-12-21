import { mkdir, readlink, symlink, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { droidexUserDataDir } from '../../droidexPaths.js';
import { codexHome } from './codexHarnessProcesses.js';

/**
 * The Codex home every Bot chat runs in. Codex runs a command its execution
 * rules allow outside the sandbox without asking, and loads rules, hooks,
 * plugins and AGENTS.md from its home, so a Bot chat runs in a home DROIDEX
 * owns that has none of them. It shares only the user's login: `auth.json` is
 * a link to theirs, so a token Codex refreshes stays one login, never a copy
 * that the other side's refresh would revoke. Rules that still load from
 * elsewhere (the system or a project's `.codex` folder) keep the chat closed.
 */
export async function botCodexHome(): Promise<string> {
  const home = join(droidexUserDataDir(), 'bot', 'codex-home');
  await mkdir(home, { recursive: true });
  const link = join(home, 'auth.json');
  const target = join(codexHome(), 'auth.json');
  const current = await readlink(link).catch(() => undefined);
  if (current !== target) {
    // Our own link, or a file Codex left in our home: either way it is replaced.
    await unlink(link).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    });
    await symlink(target, link);
  }
  return home;
}
