import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { git } from '../../gitWorktrees.js';

/**
 * What landed in a repository between then and `until`, on any branch, newest first. A merge
 * goes by its message's body, where GitHub puts the pull request's title.
 */
export async function recentCommits(
  repository: string,
  since: number,
  until = Date.now(),
): Promise<{ ts: number; text: string }[]> {
  if (!existsSync(join(repository, '.git'))) return [];
  const log = (...format: string[]) =>
    git(repository, [
      'log',
      '--exclude=refs/stash',
      '--all',
      '-n',
      '5000',
      `--since=${String(Math.floor(since / 1_000))}`,
      `--until=${String(Math.floor(until / 1_000))}`,
      ...format,
    ]);
  const [commits, merges] = await Promise.all([
    log('--no-merges', '--format=%ct %s%x00'),
    log('--merges', '--format=%ct %s%n%b%x00'),
  ]);
  return `${commits}\0${merges}`.split('\0').flatMap((entry) => {
    // Past its title, a merge's body describes the work and may list what it leaves out.
    const [, seconds, text] = /^\s*(\d+) (.+(?:\n.+)?)/.exec(entry) ?? [];
    return text ? [{ ts: Number(seconds) * 1_000, text }] : [];
  });
}
