import { useEffect, useState } from 'react';
import { desktopApi, isRemoteClient } from './desktop';
import type { SignInBrowser } from './desktopContract';

/** What DROIDEX's browser is signed in with. Like the vault, only its own window on the Mac has it. */
export function browserSignIns() {
  if (isRemoteClient()) return undefined;
  return desktopApi()?.signIns;
}

/** The browsers on this Mac to bring sign-ins from, or null until that is known. */
export function useSignInBrowsers(): SignInBrowser[] | null {
  const [browsers, setBrowsers] = useState<SignInBrowser[] | null>(null);
  useEffect(() => {
    let isCurrent = true;
    const show = (found: SignInBrowser[]) => {
      if (isCurrent) setBrowsers(found);
    };
    const looking = browserSignIns()?.browsers();
    if (looking)
      looking.then(
        (result) => {
          show(result.ok ? result.value : []);
        },
        () => {
          show([]);
        },
      );
    else show([]);
    return () => {
      isCurrent = false;
    };
  }, []);
  return browsers;
}

/** "Chrome" when it is the only one, else "another browser". */
export function browserToImportFrom(browsers: SignInBrowser[]): string {
  return browsers.length === 1 ? browsers[0].name : 'another browser';
}

export function isOnSite(host: string, site: string): boolean {
  return host === site || host.endsWith(`.${site}`);
}

/**
 * Google ends a sign-in it finds copied into another browser, on all its sites
 * at once, so theirs is never imported: the user signs in on the page instead.
 */
export function isGoogleSite(site: string): boolean {
  return /(^|\.)(google(\.[a-z]{2,3}){1,2}|youtube\.com|gmail\.com)$/.test(site);
}
