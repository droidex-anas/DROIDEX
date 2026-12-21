import { randomUUID } from 'node:crypto';
import { mkdir, readlink, rename, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { droidexUserDataDir } from '../../droidexPaths.js';
import { codexHome } from './codexHarnessProcesses.js';

/**
 * The Codex home every Bot chat runs in. Codex runs a command its execution
 * rules allow outside the sandbox without asking, and loads rules, hooks,
 * plugins and AGENTS.md from its home, so a Bot chat runs in a home DROIDEX
 * owns that has none of them. It shares only the user's file login:
 * `auth.json` is a link to theirs, so a token Codex refreshes stays one login,
 * never a copy that the other side's refresh would revoke, and `auth.lock` is
 * a link to theirs, so both homes take the same lock to write it. A login kept
 * only in the keyring is not shared, and Bot does not run on it. Rules that
 * still load from elsewhere (the system or a project's `.codex` folder) keep
 * the chat closed.
 */
export async function botCodexHome(): Promise<string> {
  const home = join(droidexUserDataDir(), 'bot', 'codex-home');
  await mkdir(home, { recursive: true });
  for (const name of ['auth.json', 'auth.lock']) {
    await linkInto(home, name);
  }
  return home;
}

async function linkInto(home: string, name: string): Promise<void> {
  const link = join(home, name);
  const target = join(codexHome(), name);
  if ((await readlink(link).catch(() => undefined)) === target) return;
  // Our own old link, or a file Codex left in our home, is replaced in one
  // rename, so two chats opening at once never collide on it.
  const staged = `${link}.${randomUUID()}`;
  await symlink(target, staged);
  await rename(staged, link);
}
