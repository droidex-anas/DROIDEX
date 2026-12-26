import { useEffect } from 'react';
import { HANDLE_PATTERN } from '../../../packages/remote/src';
import { isRemoteClient } from '../../lib/desktop';
import type { DroidexApi } from '../../lib/desktopContract';
import {
  createPublicProfileSnapshot,
  encodeProfilePayload,
  verifyPublishedProfile,
} from './profileShare';
import {
  manualPublicationRevision,
  sharedPublicationAbsent,
  writeSharedPublication,
} from './useProfilePublication';

const FIRST_CHECK_DELAY_MS = 60_000;
const REFRESH_INTERVAL_MS = 10 * 60_000;

/**
 * While a profile is public, republishes it from this laptop when its lifetime
 * totals moved: shortly after launch, then at most every ten minutes. A check
 * that finds nothing published stands down until the owner publishes.
 * Background failures are logged once and retried on the next check.
 */
function useKeepPublicProfileCurrent() {
  useEffect(() => {
    const api = window.droidex;
    if (!api || isRemoteClient()) return;
    let active = true;
    let reported = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        await republishIfStale(api, () => active);
      } catch (cause) {
        if (!reported) console.warn('Could not keep the public profile current:', cause);
        reported = true;
      }
      if (active) timer = setTimeout(() => void check(), REFRESH_INTERVAL_MS);
    };
    timer = setTimeout(() => void check(), FIRST_CHECK_DELAY_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);
}

async function republishIfStale(api: DroidexApi, isActive: () => boolean): Promise<void> {
  const { profile, pairingUrl } = await api.getRemoteState();
  // Recorded by an earlier check or the page's own lookup: unpublished
  // profiles have nothing to keep current until the owner publishes.
  if (
    !pairingUrl ||
    !HANDLE_PATTERN.test(profile.username) ||
    sharedPublicationAbsent(profile.username)
  )
    return;
  const usage = await api.getProfileUsage();
  if (usage.sync.status !== 'ready') return;
  // Read the publication after usage so the window before republishing stays short.
  const revision = manualPublicationRevision();
  if (revision === null) return;
  const stored = await api.getPublishedProfile();
  const published = stored && (await verifyPublishedProfile(stored, profile.username));
  // Unpublished: record it so the next check stands down. Unverifiable is
  // retried on the next interval, and the Profile page surfaces it to the owner.
  if (!published) {
    if (manualPublicationRevision() === revision) writeSharedPublication(profile.username, null);
    return;
  }
  if (
    published.profile.lifetimeTokens === usage.lifetimeTokens &&
    published.profile.sessions === usage.sessions
  )
    return;
  // A manual publish or revoke since the read is the owner's choice; never override it.
  if (!isActive() || manualPublicationRevision() !== revision) return;
  // The relay refuses if the owner revoked or replaced it since the read above.
  const next = await api.publishPublicProfile(
    published.payload,
    encodeProfilePayload(createPublicProfileSnapshot(profile, usage)),
  );
  // The republish replaced the payload on the relay; an open Profile panel
  // still holding the previous one would fail unpublish's exact match. A
  // manual publish or revoke during the write is the owner's choice though,
  // and its own write is the newer one.
  const verified = await verifyPublishedProfile(next, profile.username);
  if (verified && manualPublicationRevision() === revision)
    writeSharedPublication(profile.username, verified);
}

/** Mount once in the laptop window; renders nothing. */
export function PublicProfileKeeper() {
  useKeepPublicProfileCurrent();
  return null;
}
