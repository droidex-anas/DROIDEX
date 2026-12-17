import { useEffect, useState } from 'react';
import { useReviewDiff } from '../../hooks/useReviewDiff';
import { isDesktop } from '../../lib/desktop';
import { getGitEnvironment } from '../../lib/git';
import type { ProjectWorkerView } from '@droidex/protocol';
import type { DiffFile } from '../../types/vcs';

/** A worker's own checkout: the folder its chat runs in and the commit it started from. */
export interface OwnCheckout {
  cwd: string;
  baseCommit: string;
}

/** None for a worker in the Project's folder: the changes there are the user's. */
export function ownCheckout(
  session: { cwd: string } | undefined,
  worker: ProjectWorkerView | undefined,
): OwnCheckout | undefined {
  const baseCommit = worker?.baseCommit;
  return session && baseCommit ? { cwd: session.cwd, baseCommit } : undefined;
}

export interface WorkerCheckout {
  files: DiffFile[];
  /** The checkout's folder is no longer a Git checkout, such as a removed worktree. */
  gone: boolean;
}

/** The files a worker changed since the commit it started from, the basis of the count it reports. */
export function useWorkerCheckout(own: OwnCheckout | undefined): WorkerCheckout {
  const cwd = own?.cwd;
  const { files, loadingList } = useReviewDiff(cwd ?? '', 'worktree', own !== undefined, {
    since: own?.baseCommit,
  });
  const empty = own !== undefined && !loadingList && files.length === 0;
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
