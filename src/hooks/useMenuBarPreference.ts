import { useCallback, useEffect, useState } from 'react';
import type { MenuBarApi, MenuBarPreference } from '../lib/desktopContract';

/** What DROIDEX puts in the menu bar, or null until main has said. A change that fails rejects. */
export function useMenuBarPreference(
  api: MenuBarApi,
): [MenuBarPreference | null, (patch: Partial<MenuBarPreference>) => Promise<void>] {
  const [preference, setPreference] = useState<MenuBarPreference | null>(null);
  useEffect(() => {
    let hasNewer = false;
    const stop = api.onPreference((next) => {
      hasNewer = true;
      setPreference(next);
    });
    api.preference().then(
      (current) => {
        if (!hasNewer) setPreference(current);
      },
      (error: unknown) => {
        console.error('[menu-bar] The preference did not load', error);
      },
    );
    return () => {
      hasNewer = true;
      stop();
    };
  }, [api]);
  const change = useCallback(
    // Main also sends every change to each window, and one made since may be newer than this reply.
    async (patch: Partial<MenuBarPreference>) => {
      await api.setPreference(patch);
    },
    [api],
  );
  return [preference, change];
}
