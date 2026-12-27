import { useEffect, useState, type ReactNode } from 'react';
import { RefreshCw, ShieldCheck } from '@droidex/icons';
import { HANDLE_PATTERN } from '../../packages/remote/src/profile';
import { GateButton, GateLayout, GateScreen } from './GateLayout';
import { getDroidex, PublicProfilePage } from './PublicProfilePage';
import { loadPublishedProfile, type ProfileLoadResult } from './profileVerification';

const LOAD_TIMEOUT_MS = 8_000;

// Crawlers that don't run scripts still see index.html's generic title.
function usePageMeta(title: string, description: string) {
  useEffect(() => {
    document.title = title;
    document.querySelector('meta[name="description"]')?.setAttribute('content', description);
  }, [title, description]);
}

function ProfileState({
  title,
  line,
  children,
}: {
  title: string;
  line: string;
  children?: ReactNode;
}) {
  return (
    <GateLayout
      label="Profile"
      footer={
        <>
          <ShieldCheck className="size-icon-sm" aria-hidden="true" />
          Profiles are signed on their owner’s laptop
        </>
      }
    >
      <GateScreen title={title} line={line}>
        {children}
      </GateScreen>
    </GateLayout>
  );
}

export function PublicProfile({ username }: { username: string }) {
  const validUsername = HANDLE_PATTERN.test(username);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<ProfileLoadResult | { status: 'loading' }>({
    status: 'loading',
  });
  useEffect(() => {
    if (!validUsername) return;
    let active = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
    }, LOAD_TIMEOUT_MS);
    setResult({ status: 'loading' });
    void loadPublishedProfile(username, controller.signal)
      .then((next) => {
        if (active) setResult(next);
      })
      .finally(() => {
        window.clearTimeout(timeout);
      });
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [attempt, username, validUsername]);

  let title = 'Profile not found · DROIDEX';
  let description = 'DROIDEX profiles show public usage stats signed on their owner’s laptop.';
  if (validUsername) {
    title = `@${username} on DROIDEX`;
    description = `@${username}’s public DROIDEX profile.`;
  }
  if (validUsername && result.status === 'verified') {
    title = `${result.profile.displayName} (@${username}) on DROIDEX`;
    description = `@${username}’s DROIDEX profile: tokens, streaks, and the harnesses and models they use.`;
  }
  usePageMeta(title, description);

  const retry = () => {
    setAttempt((value) => value + 1);
  };
  const getApp = (
    <GateButton variant="primary" onClick={getDroidex}>
      Get DROIDEX
    </GateButton>
  );

  if (!validUsername)
    return (
      <ProfileState
        title="This profile link isn’t valid"
        line="Check the username in the link, or ask its owner to share it again."
      >
        {getApp}
      </ProfileState>
    );
  if (result.status === 'loading')
    return (
      <ProfileState
        title={`Loading @${username}`}
        line="Fetching the profile and checking its signature."
      />
    );
  if (result.status === 'not-published')
    return (
      <ProfileState
        title={`@${username} hasn’t shared a profile yet`}
        line="When they publish one, their activity, streaks and favourite tools show up here."
      >
        <div className="flex flex-col gap-2">
          {getApp}
          <GateButton icon={RefreshCw} onClick={retry}>
            Check again
          </GateButton>
        </div>
        <p className="text-caption text-muted">
          Is this you? Publish it from DROIDEX → Profile → Share.
        </p>
      </ProfileState>
    );
  if (result.status === 'unavailable')
    return (
      <ProfileState
        title="Couldn’t load this profile"
        line="The profile service didn’t answer, or asked to slow down. Wait a moment and try again."
      >
        <GateButton variant="primary" icon={RefreshCw} onClick={retry}>
          Try again
        </GateButton>
      </ProfileState>
    );
  if (result.status === 'unverified')
    return (
      <ProfileState
        title="This profile couldn’t be verified"
        line={`The published data doesn’t match @${username}’s signature, so it isn’t shown. Ask its owner to publish it again.`}
      >
        <GateButton icon={RefreshCw} onClick={retry}>
          Try again
        </GateButton>
      </ProfileState>
    );
  return <PublicProfilePage profile={result.profile} />;
}
