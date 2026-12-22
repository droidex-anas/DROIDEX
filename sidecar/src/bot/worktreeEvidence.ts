import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readlink, realpath } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { runControlledGit } from './childAllowList.js';

async function fileDigest(root: string, name: string, algorithm: string) {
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
  const digest = createHash(algorithm).update(`blob ${String(stat.size)}\0`);
  let mode: string;
  if (stat.isSymbolicLink()) {
    mode = '120000';
    digest.update(await readlink(path, { encoding: 'buffer' }));
  } else if (stat.isFile()) {
    mode = (stat.mode & 0o100n) === 0n ? '100644' : '100755';
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      for await (const chunk of file.createReadStream({ autoClose: false })) {
        if (!Buffer.isBuffer(chunk)) throw new Error('Could not read worktree bytes.');
        digest.update(chunk);
      }
    } finally {
      await file.close();
    }
  } else {
    throw new Error('Unsupported worktree entry.');
  }
  const after = await lstat(path, { bigint: true });
  if (stat.ino !== after.ino || stat.ctimeNs !== after.ctimeNs || stat.size !== after.size)
    throw new Error('Worktree entry changed while reading.');
  return `${mode} ${digest.digest('hex')}`;
}

/** Git's status letters alone do not distinguish an edit to an already-dirty file. */
export async function readWorktreeEvidence(cwd: string, branch: string) {
  const metadata = () =>
    Promise.all([
      runControlledGit(cwd, ['rev-parse', '--show-toplevel', 'HEAD']),
      runControlledGit(cwd, ['symbolic-ref', '--short', 'HEAD']),
      runControlledGit(cwd, ['-c', 'core.fsmonitor=false', 'ls-files', '--stage', '-z']),
      runControlledGit(cwd, [
        '-c',
        'core.fsmonitor=false',
        'ls-files',
        '--others',
        '--exclude-standard',
        '-z',
      ]),
    ]);
  try {
    const before = await metadata();
    const [location, ref, index, untracked] = before;
    const [root, head] = location?.trimEnd().split('\n') ?? [];
    if (
      root !== cwd ||
      !head ||
      ref?.trim() !== branch ||
      index === undefined ||
      untracked === undefined
    )
      return undefined;
    const tree = await runControlledGit(cwd, ['ls-tree', '-rz', head]);
    if (tree === undefined) return undefined;
    const tracked = new Map<string, string>();
    const untrackedNames = untracked.split('\0').filter(Boolean);
    const algorithm = head.length === 64 ? 'sha256' : 'sha1';
    let clean = untrackedNames.length === 0;
    for (const entry of index.split('\0').filter(Boolean)) {
      const tab = entry.indexOf('\t');
      const [mode, oid, stage] = entry.slice(0, tab).split(' ');
      if (tab < 0 || mode === '160000' || stage !== '0') return undefined;
      tracked.set(entry.slice(tab + 1), `${mode} ${oid}`);
    }
    const committed = tree.split('\0').filter(Boolean);
    clean &&=
      committed.length === tracked.size &&
      committed.every((entry) => {
        const tab = entry.indexOf('\t');
        return tracked.get(entry.slice(tab + 1)) === entry.slice(0, tab).replace(' blob ', ' ');
      });
    const digest = createHash('sha256').update(JSON.stringify([cwd, branch, head, index]));
    const files = [...new Set([...tracked.keys(), ...untrackedNames])].sort();
    for (let offset = 0; offset < files.length; offset += 16) {
      const batch = files.slice(offset, offset + 16);
      const content = await Promise.all(batch.map((name) => fileDigest(cwd, name, algorithm)));
      clean &&= batch.every((name, i) => tracked.get(name) === content[i]);
      digest.update(JSON.stringify([batch, content]));
    }
    const after = await metadata();
    if (after.some((value, i) => value !== before[i])) return undefined;
    return { head, worktree: digest.digest('hex'), clean };
  } catch {
    return undefined;
  }
}
