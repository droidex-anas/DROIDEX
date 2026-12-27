import { useEffect, useState } from 'react';
import { simulatorApi } from '../../lib/simulator';

/** Whether an iOS app in the folder could run on this Mac's simulators. */
export function useIosProject(folder: string | undefined): boolean {
  const [found, setFound] = useState<string | null>(null);
  useEffect(() => {
    const api = simulatorApi();
    if (!api || !folder) return;
    let isCurrent = true;
    void api
      .hasProject(folder)
      // Asking Xcode takes a second or two, which other projects are spared.
      .then((hasProject) => (hasProject && isCurrent ? api.support() : undefined))
      .then((support) => {
        if (isCurrent && support?.ok) setFound(folder);
      });
    return () => {
      isCurrent = false;
    };
  }, [folder]);
  return found !== null && found === folder;
}
