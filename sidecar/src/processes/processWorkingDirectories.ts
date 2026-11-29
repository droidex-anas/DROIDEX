import { readlink } from 'node:fs/promises';
import { defaultCommandRunner } from './processTree.js';

export async function listWorkingDirectories(pids: number[]): Promise<Map<number, string>> {
  if (pids.length === 0) return new Map();
  if (process.platform === 'linux') {
    const entries = await Promise.all(
      pids.map(async (pid) => {
        const cwd = await readlink(`/proc/${String(pid)}/cwd`).catch(() => undefined);
        return cwd ? [[pid, cwd] as const] : [];
      }),
    );
    return new Map(entries.flat());
  }
  // lsof may return a partial list when a process exits. Missing live entries
  // remain unknown to the caller and conservatively keep the checkout.
  const output = await defaultCommandRunner('lsof', [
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
