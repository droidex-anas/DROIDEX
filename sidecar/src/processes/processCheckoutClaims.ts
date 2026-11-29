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
      appSessionId: string;
      startedAt: number;
      cwds: Set<string>;
    }
  >();

  usesWorktree(
    cwd: string,
    observed: OwnedProcess[],
    directories: ReadonlyMap<number, string>,
    current: OwnedProcess[],
  ): boolean {
    const root = canonicalPath(cwd);
    const before = new Map(observed.map((entry) => [entry.row.pid, entry]));
    const alive = new Map(current.map((entry) => [entry.row.pid, entry]));
    for (const [pid, claim] of this.claims) {
      const entry = alive.get(pid);
      if (entry?.appSessionId !== claim.appSessionId || !sameProcess(claim, entry.row))
        this.claims.delete(pid);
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
        appSessionId,
        startedAt: row.startedAt,
        cwds: new Set<string>(),
      };
      claim.cwds.add(canonicalPath(directory));
      this.claims.set(row.pid, claim);
    }
    return (
      unknown ||
      [...this.claims.values()].some((claim) =>
        [...claim.cwds].some((path) => pathWithin(root, path)),
      )
    );
  }
}
