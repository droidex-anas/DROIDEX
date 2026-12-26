import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { openBrowser } from '../../lib/commands';
import { profileOfPage, switchPageProfile, useBrowserProfiles } from '../../lib/browserProfiles';

/** Opens Google's sign-in page beside the chat, on a profile. Undefined with no chat to open it in. */
export function useGoogleSignIn(): ((profile: string) => Promise<void>) | undefined {
  const dispatch = useStoreDispatch();
  const profiles = useBrowserProfiles();
  const appSessionId = useStoreSelector((state) => state.activeAppSessionId);
  const isInSettings = useStoreSelector((state) => state.settingsOpen);
  const browserSessionId = useStoreSelector((state) =>
    appSessionId && appSessionId in state.browsers
      ? state.browsers[appSessionId].browserSessionId
      : undefined,
  );
  if (!appSessionId || !profiles) return undefined;
  return async (profile) => {
    if (profileOfPage(profiles, browserSessionId) !== profile)
      await switchPageProfile(browserSessionId, profile);
    if (isInSettings) dispatch({ type: 'TOGGLE_SETTINGS' });
    dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'browser', appSessionId });
    openBrowser({ appSessionId, url: 'https://accounts.google.com/' });
  };
}
