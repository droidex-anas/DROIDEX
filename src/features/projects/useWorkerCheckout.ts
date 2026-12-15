import { useEffect, useState } from 'react';
import { useReviewDiff } from '../../hooks/useReviewDiff';
import { isDesktop } from '../../lib/desktop';
import { getGitEnvironment } from '../../lib/git';
import type { DiffFile } from '../../types/vcs';

export interface WorkerCheckout {
  files: DiffFile[];
  /** The checkout's folder is no longer a Git checkout, such as a removed worktree. */
  gone: boolean;
}

/** The files a worker's checkout changed against its base, as Review lists them. */
export function useWorkerCheckout(cwd: string | undefined): WorkerCheckout {
  const { files, loadingList } = useReviewDiff(cwd ?? '', 'worktree', cwd !== undefined);
  const empty = cwd !== undefined && !loadingList && files.length === 0;
  const [goneAt, setGoneAt] = useState<string>();
  useEffect(() => {
    // Git lists nothing for a checkout that is gone, so only an empty list asks whether it is there.
    if (!cwd || !empty || !isDesktop()) return;
    let current = true;
    void getGitEnvironment(cwd).then((environment) => {
      if (current) setGoneAt(environment.isRepo ? undefined : cwd);
    });
    return () => {
      current = false;
    };
  }, [cwd, empty]);
  return { files, gone: empty && goneAt === cwd };
}
