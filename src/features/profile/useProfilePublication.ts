import { useEffect, useState, useSyncExternalStore } from 'react';
import { HANDLE_PATTERN } from '../../../packages/remote/src';
import {
  encodeProfilePayload,
  verifyPublishedProfile,
  type DecodedPublishedProfile,
  type PublicProfileSnapshot,
} from './profileShare';

type Mutation = 'publish' | 'update' | 'unpublish';
interface Lookup {
  username: string;
  state: 'unknown' | 'checking' | 'known';
}

// Manual publish and revoke calls in this window. A background refresh that
// overlaps one stands down rather than republish over the owner's choice.
const manualMutations = { inFlight: 0, revision: 0 };

// The verified publication, shared with the background keeper
// (PublicProfileKeeper): its republish replaces the payload on the relay, and
// a panel still holding the previous one would fail the relay's exact-match
// unpublish. One slot is enough — the laptop publishes one user's profile.
const sharedPublication = {
  username: '',
  publication: null as DecodedPublishedProfile | null,
  // Every write bumps the revision, so a read that started before a newer
  // write (the keeper's republish, a manual publish) never overwrites it.
  revision: 0,
  listeners: new Set<() => void>(),
};

/** Also written by the keeper after a republish, so an open panel never revokes a stale payload. */
export function writeSharedPublication(
  username: string,
  publication: DecodedPublishedProfile | null,
): void {
  sharedPublication.username = username;
  sharedPublication.publication = publication;
  sharedPublication.revision += 1;
  for (const listener of sharedPublication.listeners) listener();
}

function subscribeSharedPublication(listener: () => void): () => void {
  sharedPublication.listeners.add(listener);
  return () => {
    sharedPublication.listeners.delete(listener);
  };
}

/** True once a lookup has answered that this username has no publication. */
export function sharedPublicationAbsent(username: string): boolean {
  return sharedPublication.username === username && sharedPublication.publication === null;
}

/** The settled manual-mutation revision, or null while one is in flight. */
export function manualPublicationRevision(): number | null {
  return manualMutations.inFlight > 0 ? null : manualMutations.revision;
}

function errorMessage(cause: unknown, message: string) {
  return cause instanceof Error ? cause.message : message;
}

function desktopApi() {
  const api = window.droidex;
  if (!api) throw new Error('Profile publishing is available in the desktop app.');
  return api;
}

async function readPublishedProfile(username: string): Promise<DecodedPublishedProfile | null> {
  const value = await desktopApi().getPublishedProfile();
  if (!value) return null;
  const published = await verifyPublishedProfile(value, username);
  if (!published) throw new Error('The published profile could not be verified. Publish it again.');
  return published;
}

/**
 * The verified public profile for `username`: looked up whenever the username
 * or Remote readiness changes, and published, updated or revoked on request.
 * `known` is true only once the relay has answered for this username, so an
 * absent publication is never mistaken for "not published".
 */
export function useProfilePublication(username: string, publishingReady: boolean) {
  const publication = useSyncExternalStore(subscribeSharedPublication, () =>
    sharedPublication.username === username ? sharedPublication.publication : null,
  );
  const setPublication = (value: DecodedPublishedProfile | null) => {
    writeSharedPublication(username, value);
  };
  const [lookup, setLookup] = useState<Lookup>({ username: '', state: 'unknown' });
  const [error, setError] = useState('');
  const [mutation, setMutation] = useState<Mutation | null>(null);

  useEffect(() => {
    let active = true;
    setError('');
    if (!publishingReady || !HANDLE_PATTERN.test(username)) {
      setLookup({ username, state: 'unknown' });
      return () => {
        active = false;
      };
    }
    setLookup({ username, state: 'checking' });
    const revision = sharedPublication.revision;
    void readPublishedProfile(username)
      .then((value) => {
        if (!active) return;
        if (sharedPublication.revision === revision) setPublication(value);
        setLookup({ username, state: 'known' });
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setLookup({ username, state: 'unknown' });
        setError(errorMessage(cause, 'Could not check your public profile.'));
      });
    return () => {
      active = false;
    };
  }, [username, publishingReady]);

  const current = publication?.profile.username === username ? publication : null;
  const known = lookup.username === username && lookup.state === 'known';
  const checking = lookup.username === username && lookup.state === 'checking';

  const refetch = async () => {
    setLookup({ username, state: 'checking' });
    const revision = sharedPublication.revision;
    try {
      const value = await readPublishedProfile(username);
      if (sharedPublication.revision === revision) setPublication(value);
      setLookup({ username, state: 'known' });
    } catch {
      // Keep the last verified publication visible if the conflict refresh fails.
      setLookup({ username, state: 'unknown' });
    }
  };

  const mutate = async (next: Mutation, action: () => Promise<void>, failure: string) => {
    setMutation(next);
    setError('');
    manualMutations.inFlight += 1;
    try {
      await action();
      return true;
    } catch (cause) {
      const message = errorMessage(cause, failure);
      setError(message);
      // The relay may hold a newer payload than the panel — the keeper's
      // republish skipped its shared write because this action was in flight
      // — so read back what the relay actually has rather than leave the next
      // update or unpublish to conflict on the stale one.
      await refetch();
      return false;
    } finally {
      manualMutations.inFlight -= 1;
      manualMutations.revision += 1;
      setMutation(null);
    }
  };

  const publish = (snapshot: PublicProfileSnapshot) => {
    if (!publishingReady || (!current && !known)) return Promise.resolve(false);
    return mutate(
      current ? 'update' : 'publish',
      async () => {
        const next = await desktopApi().publishPublicProfile(
          current?.payload ?? null,
          encodeProfilePayload(snapshot),
        );
        const verified = await verifyPublishedProfile(next, username);
        if (!verified) throw new Error('The published profile could not be verified.');
        setPublication(verified);
        setLookup({ username, state: 'known' });
      },
      'Could not publish your profile.',
    );
  };

  const unpublish = () => {
    if (!current) return Promise.resolve(false);
    return mutate(
      'unpublish',
      async () => {
        await desktopApi().revokePublicProfile(current.payload);
        setPublication(null);
        setLookup({ username, state: 'known' });
      },
      'Could not unpublish your profile.',
    );
  };

  return { publication: current, known, checking, error, mutation, publish, unpublish };
}
