import { canonicalPath, pathWithin } from '../filesystemPaths.js';
import { sameProcess, type ProcessRecord } from './processTree.js';

interface OwnedProcess {
  appSessionId: string;
  row: ProcessRecord;
}

// A process's checkout is independent of later chat activity. Keep every cwd
// observed for that identity until it exits, including across a later chdir.
export class ProcessCheckoutClaims {
  private readonly claims = new Map<
    number,
    {
      startedAt: number;
      command: string;
      cwds: Set<string>;
    }
  >();

  usesWorktree(
    cwd: string,
    observed: OwnedProcess[],
    directories: ReadonlyMap<number, string>,
    current: OwnedProcess[],
    table: readonly ProcessRecord[],
  ): boolean {
    const root = canonicalPath(cwd);
    const before = new Map(observed.map((entry) => [entry.row.pid, entry]));
    const alive = new Map(table.map((row) => [row.pid, row]));
    for (const [pid, claim] of this.claims) {
      // Reparenting does not end a process's claim. Only disappearance from the
      // OS table or replacement of the same pid does.
      const row = alive.get(pid);
      if (!sameProcess(claim, row)) this.claims.delete(pid);
    }
    let unknown = false;
    for (const { appSessionId, row } of current) {
      const prior = before.get(row.pid);
      const directory = directories.get(row.pid);
      if (prior?.appSessionId !== appSessionId || !sameProcess(row, prior.row) || !directory) {
        unknown = true;
        continue;
      }
      const claim = this.claims.get(row.pid) ?? {
        startedAt: row.startedAt,
        command: row.command,
        cwds: new Set<string>(),
      };
      claim.cwds.add(canonicalPath(directory));
      this.claims.set(row.pid, claim);
    }
    const claimed = [...this.claims.values()].some((claim) =>
      [...claim.cwds].some((path) => pathWithin(root, path)),
    );
    const systemUse = table.some((row) => {
      const directory = directories.get(row.pid);
      return directory !== undefined && pathWithin(root, canonicalPath(directory));
    });
    return unknown || claimed || systemUse;
  }
}
