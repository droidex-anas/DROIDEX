import { useEffect, useState } from 'react';
import { isProfilePhoto } from '../../../packages/remote/src/photo';
import type { RemoteProfile } from '../../../packages/remote/src/desktop';

// The last profile the laptop reported, so the sidebar and the browser's gate
// screens show who you are before it answers. Remote's Forget browser clears
// it with every other droidex- key.
const KNOWN_PROFILE_KEY = 'droidex-profile-known';

export function readKnownProfile(): RemoteProfile | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KNOWN_PROFILE_KEY) ?? 'null');
    if (typeof value !== 'object' || value === null) return null;
    const { displayName, username, photo } = value as Record<string, unknown>;
    if (typeof displayName !== 'string' || typeof username !== 'string') return null;
    return typeof photo === 'string' && isProfilePhoto(photo)
      ? { displayName, username, photo }
      : { displayName, username };
  } catch {
    return null;
  }
}

function rememberProfile({ displayName, username, photo }: RemoteProfile): void {
  const text = JSON.stringify({ displayName, username, photo });
  try {
    if (localStorage.getItem(KNOWN_PROFILE_KEY) !== text)
      localStorage.setItem(KNOWN_PROFILE_KEY, text);
  } catch {
    // Without storage the next load waits for the laptop before showing the profile.
  }
}

/** The laptop's profile, or the one it last reported while it has not answered yet. */
export function useKnownProfile(profile: RemoteProfile | undefined): RemoteProfile | null {
  const [known] = useState(readKnownProfile);
  useEffect(() => {
    if (profile) rememberProfile(profile);
  }, [profile]);
  return profile ?? known;
}
