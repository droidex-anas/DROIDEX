import { useMemo, useState } from 'react';
import { Globe, Lock, Pencil, Upload } from '@droidex/icons';
import { HARNESSES, type ProviderKind } from '@droidex/protocol';
import { hasReportedTokens, HANDLE_PATTERN } from '../../../packages/remote/src';
import type { RemoteProfile, RemoteState } from '../../../packages/remote/src/desktop';
import { Button } from '../../components/ui/Button';
import { Page } from '../../components/ui/Page';
import { useStoreDispatch } from '../../hooks/useStore';
import { isRemoteClient } from '../../lib/desktop';
import { ipcErrorMessage } from '../../lib/ipcError';
import { pixelCreature } from '../../lib/pixelCreature';
import { isRemoteSetUp, useRemoteAccess } from '../remote/useRemoteAccess';
import { dayKeyInTimeZone } from './activityCalendar';
import { useKnownProfile } from './knownProfile';
import { ProfileActivity } from './ProfileActivity';
import { ProfileAura } from './ProfileAura';
import { ProfileAvatar, profileSeed } from './ProfileAvatar';
import { ProfileBreakdown } from './ProfileBreakdown';
import { ProfileEditDialog } from './ProfileEditDialog';
import { ProfileInsights } from './ProfileInsights';
import { ProfileShareDialog } from './ProfileShareDialog';
import { ProfileStats } from './ProfileStats';
import {
  createPublicProfileSnapshot,
  type ProfileIdentity,
  type ProfileUsageSnapshot,
  type PublicProfileSnapshot,
} from './profileShare';
import { useProfilePublication } from './useProfilePublication';
import { formatDays, formatTokens } from './usageFormat';
import { useProfileUsage } from './useProfileUsage';

const OFFICIAL_CLIENT_URL = 'https://droidex.vercel.app';
const NO_PROFILE: RemoteProfile = { displayName: '', username: '' };

const SOURCE_HARNESSES: Record<
  keyof ProfileUsageSnapshot['sync']['sources'],
  readonly ProviderKind[]
> = {
  jsonl: ['claude', 'codex', 'copilot', 'grok', 'antigravity'],
  droid: ['droid'],
  openCode: ['opencode'],
};

function isComplete(profile: ProfileIdentity): boolean {
  return profile.displayName.trim() !== '' && HANDLE_PATTERN.test(profile.username);
}

function profileUrl(clientUrl: string, username: string): string {
  const origin = URL.canParse(clientUrl) ? new URL(clientUrl).origin : OFFICIAL_CLIENT_URL;
  return `${origin}/public/${encodeURIComponent(username)}`;
}

function profileStats(usage: ProfileUsageSnapshot | null) {
  const tokens = (count: number) =>
    usage && hasReportedTokens(usage) ? formatTokens(count) : 'Not reported';
  return [
    { label: 'Lifetime tokens', value: usage && tokens(usage.lifetimeTokens) },
    { label: 'Peak day', value: usage && tokens(usage.peakDayTokens) },
    { label: 'Active days', value: usage && formatDays(usage.ranges.all.activeDays) },
    { label: 'Longest streak', value: usage && formatDays(usage.longestStreak) },
    { label: 'Current streak', value: usage && formatDays(usage.currentStreak) },
  ];
}

/** What the page says while it has no numbers: still reading, failed, or nothing yet. */
function usageStatus(usage: ProfileUsageSnapshot | null): string {
  if (!usage) return 'Reading your history';
  const { status, sources } = usage.sync;
  if (status === 'error') return 'Your history could not be read. Restart DROIDEX to try again.';
  if (status === 'indexing') {
    const waiting = (Object.keys(SOURCE_HARNESSES) as (keyof typeof SOURCE_HARNESSES)[])
      .filter((source) => sources[source] !== 'ready')
      .flatMap((source) => SOURCE_HARNESSES[source].map((harness) => HARNESSES[harness].name));
    return `Reading your ${new Intl.ListFormat('en').format(waiting)} history`;
  }
  return usage.totals.events === 0
    ? 'Nothing here yet. Your activity shows once an agent has worked for you.'
    : 'Your agents did not report how many tokens they used.';
}

function usernameLock(
  state: RemoteState,
  browser: boolean,
  published: boolean,
  unverified: boolean,
): string | null {
  // A browser cannot move the laptop's Remote address, which is the username.
  if (browser) return 'Change your username in DROIDEX on your laptop.';
  if (published) return 'Your username is part of your public link. Unpublish to change it.';
  if (state.authenticatorReady || isRemoteSetUp(state)) {
    return 'Your username is your Remote address. Reset pairing in Connections to change it.';
  }
  return unverified ? 'Your username can change once your public page has been checked.' : null;
}

function publishBlocker(
  usage: ProfileUsageSnapshot | null,
  publication: ReturnType<typeof useProfilePublication>,
  remoteReady: boolean,
): { text: string; remote: boolean } | null {
  if (!remoteReady) {
    return {
      text: 'Your page is published at your Remote address, so set up Remote first.',
      remote: true,
    };
  }
  if (usage?.sync.status !== 'ready') {
    return { text: 'You can publish once your history has been read.', remote: false };
  }
  if (publication.checking) return { text: 'Checking your public page…', remote: false };
  if (!publication.known) {
    return {
      text: 'Your public page could not be checked. Open Connections to see why.',
      remote: true,
    };
  }
  return null;
}

/** Who can see the page, under your name. */
function Visibility({
  browser,
  published,
  username,
}: {
  browser: boolean;
  published: boolean;
  username: string;
}) {
  // A browser cannot look up the publication, so it claims neither.
  if (browser) {
    return username ? (
      <p className="relative mt-1 max-w-full truncate text-body text-muted">@{username}</p>
    ) : null;
  }
  return published ? (
    <p className="relative mt-1 flex max-w-full items-center gap-1 text-body text-muted">
      <Globe className="size-icon-sm shrink-0" aria-hidden="true" />
      <span className="truncate">Public as @{username}</span>
    </p>
  ) : (
    <p className="relative mt-1 flex items-center gap-1 text-body text-muted">
      <Lock className="size-icon-sm shrink-0" aria-hidden="true" />
      Only on this computer
    </p>
  );
}

/** Who you are and what your agents did for you, on a page of its own. */
export function ProfilePage() {
  const dispatch = useStoreDispatch();
  const remote = useRemoteAccess();
  const { usage, error: usageError, refresh } = useProfileUsage();
  const browser = isRemoteClient();
  const profile = useKnownProfile(remote.state?.profile) ?? NO_PROFILE;
  const remoteReady = Boolean(remote.state?.pairingUrl);
  const publication = useProfilePublication(profile.username, remoteReady);
  const [dialog, setDialog] = useState<'nickname' | 'identity' | 'share' | null>(null);

  const ready = usage?.sync.status === 'ready' ? usage : null;
  const prepared = useMemo<{ snapshot: PublicProfileSnapshot | null; error: string }>(() => {
    if (!ready || !isComplete(profile)) return { snapshot: null, error: '' };
    try {
      return { snapshot: createPublicProfileSnapshot(profile, ready), error: '' };
    } catch (cause) {
      return { snapshot: null, error: ipcErrorMessage(cause) };
    }
  }, [profile, ready]);

  const published = publication.publication !== null;
  const seed = profileSeed(profile);
  const { color } = pixelCreature(seed);
  const error = remote.error || usageError || prepared.error;
  const closeDialog = () => {
    setDialog(null);
  };

  return (
    <Page
      measure="reading"
      bar={
        <>
          <Button
            variant="ghost"
            size="sm"
            icon={Pencil}
            className="ml-auto"
            disabled={!remote.state}
            onClick={() => {
              setDialog('nickname');
            }}
          >
            Edit
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon={Upload}
            disabled={!remote.state}
            onClick={() => {
              // A card needs a name and an address on it, so those come first.
              setDialog(isComplete(profile) ? 'share' : 'identity');
            }}
          >
            Share
          </Button>
        </>
      }
    >
      <header className="relative flex flex-col items-center pb-8 pt-7 text-center">
        <ProfileAura seed={seed} />
        {/* Above the aura, which would otherwise paint over a photo. */}
        <div className="relative">
          <ProfileAvatar seed={seed} photo={profile.photo} size={72} />
        </div>
        <h1 className="relative mt-6 max-w-full truncate text-heading text-primary">
          {profile.displayName || 'Your activity'}
        </h1>
        <Visibility browser={browser} published={published} username={profile.username} />
      </header>

      <div className="flex flex-col gap-6">
        {error !== '' && (
          <div role="alert" className="flex items-center justify-center gap-3">
            <p className="text-body text-danger">{error}</p>
            <Button size="sm" onClick={() => void refresh()}>
              Try again
            </Button>
          </div>
        )}
        <ProfileStats stats={profileStats(ready)} />
        <ProfileActivity
          activity={ready && { days: ready.days, reported: hasReportedTokens(ready) }}
          today={dayKeyInTimeZone(
            Date.now(),
            ready?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
          )}
          color={color}
          status={usageStatus(usage)}
        />
        {ready && ready.totals.events > 0 && (
          <>
            <ProfileBreakdown usage={ready} color={color} />
            <ProfileInsights usage={ready} color={color} />
          </>
        )}
      </div>

      {(dialog === 'nickname' || dialog === 'identity') && remote.state && (
        <ProfileEditDialog
          profile={profile}
          sharing={dialog === 'identity'}
          usernameLock={usernameLock(
            remote.state,
            browser,
            published,
            remoteReady && HANDLE_PATTERN.test(profile.username) && !publication.known,
          )}
          onSave={(next) => {
            if (!window.droidex) throw new Error('Open the desktop app to edit your profile.');
            return window.droidex.configureRemote({ profile: next });
          }}
          onSaved={() => {
            setDialog(dialog === 'identity' ? 'share' : null);
          }}
          onClose={closeDialog}
        />
      )}
      {dialog === 'share' && remote.state && (
        <ProfileShareDialog
          url={profileUrl(remote.state.clientUrl, profile.username)}
          snapshot={prepared.snapshot}
          photo={profile.photo}
          publishHere={!browser}
          publication={publication}
          blocker={browser ? null : publishBlocker(usage, publication, remoteReady)}
          onOpenRemote={() => {
            closeDialog();
            dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'Connections' } });
          }}
          onClose={closeDialog}
        />
      )}
    </Page>
  );
}
