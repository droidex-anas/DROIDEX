import { useEffect, useSyncExternalStore } from 'react';
import { remountBrowserPage } from './browserHost';
import type { BrowserProfiles, SignInResult } from './desktopContract';
import { browserSignIns } from './signIns';

// The profiles of DROIDEX's browser, as main last told them. Only this window
// changes them, so they are read again after each change.
let known: BrowserProfiles | null = null;
const listeners = new Set<() => void>();

export async function refreshBrowserProfiles(): Promise<void> {
  const result = await browserSignIns()?.profiles();
  if (!result?.ok) return;
  known = result.value;
  for (const listener of listeners) listener();
}

/** Null until they are known, and where there is no browser of one's own. */
export function useBrowserProfiles(): BrowserProfiles | null {
  useEffect(() => {
    refreshBrowserProfiles().catch((error: unknown) => {
      console.error('Reading the browser profiles failed:', error);
    });
  }, []);
  return useSyncExternalStore(subscribe, () => known);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The profile a page is on, or will open with. */
export function profileOfPage(all: BrowserProfiles, browserSessionId: string | undefined): string {
  return (browserSessionId && all.pages[browserSessionId]) ?? all.latest;
}

type Result<Value> = SignInResult<Value> | undefined;

/** Puts a chat's page on a profile. Without a page yet, the next one opens with it. */
export async function switchPageProfile(
  browserSessionId: string | undefined,
  id: string,
): Promise<Result<void>> {
  const result = await browserSignIns()?.useProfile({ browserSessionId, id });
  if (result?.ok && browserSessionId) remountBrowserPage(browserSessionId);
  await refreshBrowserProfiles();
  return result;
}

export async function removeBrowserProfile(id: string): Promise<Result<string[]>> {
  const result = await browserSignIns()?.removeProfile({ id });
  if (result?.ok) for (const page of result.value) remountBrowserPage(page);
  await refreshBrowserProfiles();
  return result;
}
