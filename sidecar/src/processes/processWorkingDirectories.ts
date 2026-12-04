import { readlink } from 'node:fs/promises';
import { tolerantCommandRunner } from './processTree.js';

export async function listWorkingDirectories(pids: number[]): Promise<Map<number, string>> {
  if (pids.length === 0) return new Map();
  // Windows exposes no supported user-mode cwd inventory. Deletion cleanup
  // treats unavailable evidence as in use rather than risking an open checkout.
  if (process.platform === 'win32')
    throw new Error('Process working directories are unavailable on Windows.');
  if (process.platform === 'linux') {
    const entries = await Promise.all(
      pids.map(async (pid) => {
        const cwd = await readlink(`/proc/${String(pid)}/cwd`).catch(() => undefined);
        return cwd ? [[pid, cwd] as const] : [];
      }),
    );
    return new Map(entries.flat());
  }
  // lsof may return a partial list when a process exits. Missing entries for
  // owned work remain unknown to the caller; unowned gaps stay outside the
  // best-effort external-process evidence cleanup can observe.
  const output = await tolerantCommandRunner('lsof', [
    '-a',
    '-p',
    pids.join(','),
    '-d',
    'cwd',
    '-Fpn',
  ]);
  const directories = new Map<number, string>();
  let pid = 0;
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (pid && line.startsWith('n/')) directories.set(pid, line.slice(1));
  }
  return directories;
}
