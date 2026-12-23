import { useEffect, useState } from 'react';
import { useStoreSelector } from '../../../hooks/useStore';
import { getRepoStatus } from '../../../lib/desktop';

/** More folders than this read as a list to sort through; any other can still be chosen. */
const MOST_FOLDERS = 4;

/** The root of the Git checkout a folder belongs to, or null when it is in none. */
export async function checkoutRoot(folder: string): Promise<string | null> {
  return (await getRepoStatus(folder))?.repoRoot ?? null;
}

/** The workspaces the app already knows that the bot could work in. */
export function useCheckouts(): string[] {
  const workspaces = useStoreSelector((state) => state.workspaceCwds);
  const [checkouts, setCheckouts] = useState<string[]>([]);
  useEffect(() => {
    let current = true;
    void Promise.all(workspaces.map(checkoutRoot)).then((roots) => {
      if (!current) return;
      const found = new Set(roots.filter((root) => root !== null));
      setCheckouts([...found].slice(0, MOST_FOLDERS));
    });
    return () => {
      current = false;
    };
  }, [workspaces]);
  return checkouts;
}
