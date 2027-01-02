import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, readlink, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { runControlledGit } from './checkoutGit.js';

const GIT_LIST_BUFFER = 32 * 1024 * 1024;

async function hashFile(path: string, size: bigint) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const digest = createHash('sha256');
    if (size <= 65_536n) return digest.update(await file.readFile()).digest('hex');
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      if (!Buffer.isBuffer(chunk)) throw new Error('Could not read worktree bytes.');
      digest.update(chunk);
    }
    return digest.digest('hex');
  } finally {
    await file.close();
  }
}

async function entryDigest(root: string, name: string, gitlink: boolean) {
  const path = join(root, name);
  if (relative(root, path) !== name || name.startsWith('../') || name.includes('\uFFFD'))
    throw new Error('Invalid Git path.');
  const parent = dirname(path);
  const stat = await lstat(path, { bigint: true }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!stat) return undefined;
  if ((await realpath(parent)) !== parent) throw new Error('Worktree parent moved.');
  if (gitlink && stat.isDirectory()) {
    if ((await realpath(path)) !== path) throw new Error('Submodule path moved.');
    if ((await readdir(path)).length === 0) return 'uninitialized';
    const submodule = await readTree(path);
    if (!submodule) throw new Error('Could not read submodule worktree.');
    return `submodule ${submodule.worktree}`;
  }
  let digest: string;
  let mode: string;
  if (stat.isSymbolicLink()) {
    mode = '120000';
    digest = createHash('sha256')
      .update(await readlink(path, { encoding: 'buffer' }))
      .digest('hex');
  } else if (stat.isFile()) {
    mode = (stat.mode & 0o100n) === 0n ? '100644' : '100755';
    digest = await hashFile(path, stat.size);
  } else {
    throw new Error('Unsupported worktree entry.');
  }
  const after = await lstat(path, { bigint: true });
  if (stat.ino !== after.ino || stat.ctimeNs !== after.ctimeNs || stat.size !== after.size)
    throw new Error('Worktree entry changed while reading.');
  return `${mode} ${digest}`;
}

interface WorktreeEvidence {
  head: string;
  worktree: string;
  clean: boolean;
}

async function readTree(cwd: string, branch?: string): Promise<WorktreeEvidence | undefined> {
  const list = (args: string[]) =>
    runControlledGit(
      cwd,
      ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args],
      GIT_LIST_BUFFER,
    );
  const metadata = () =>
    Promise.all([
      runControlledGit(cwd, ['rev-parse', '--show-toplevel', 'HEAD']),
      branch === undefined ? undefined : runControlledGit(cwd, ['symbolic-ref', '--short', 'HEAD']),
      list(['ls-files', '--stage', '-z']),
      list([
        'status',
        '--porcelain=v1',
        '--no-renames',
        '--untracked-files=all',
        '--ignore-submodules=none',
        '-z',
      ]),
    ]);
  const before = await metadata();
  const [location, ref, index, status] = before;
  const [root, head] = location?.trimEnd().split(/\r?\n/) ?? [];
  if (
    !root ||
    // Git prints forward slashes on Windows.
    resolve(root) !== cwd ||
    !head ||
    ref?.trim() !== branch ||
    index === undefined ||
    status === undefined
  )
    return undefined;
  const entries = new Map<string, boolean>();
  for (const entry of index.split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    const [mode] = entry.slice(0, tab).split(' ');
    if (tab < 0) return undefined;
    entries.set(entry.slice(tab + 1), mode === '160000');
  }
  for (const entry of status.split('\0')) {
    if (entry.startsWith('?? ')) entries.set(entry.slice(3), false);
  }
  // Git decides cleanliness (including filters and eol rules), but its status
  // letters cannot distinguish successive edits to an already-dirty file.
  const digest = createHash('sha256').update(JSON.stringify([cwd, branch, head, index, status]));
  const files = [...entries.keys()].sort();
  for (let offset = 0; offset < files.length; offset += 16) {
    const batch = files.slice(offset, offset + 16);
    const content = await Promise.all(
      batch.map((name) => entryDigest(cwd, name, entries.get(name) === true)),
    );
    digest.update(JSON.stringify([batch, content]));
  }
  const after = await metadata();
  if (after.some((value, i) => value !== before[i])) return undefined;
  return { head, worktree: digest.digest('hex'), clean: status === '' };
}

export async function readWorktreeEvidence(cwd: string, branch: string) {
  try {
    return await readTree(cwd, branch);
  } catch {
    return undefined;
  }
}
