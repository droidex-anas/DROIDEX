import { useEffect, useRef } from 'react';
import { Settings } from '@droidex/icons';
import { useKnownProfile } from '../features/profile/knownProfile';
import { ProfileAvatar, profileSeed } from '../features/profile/ProfileAvatar';
import { useRemoteAccess } from '../features/remote/useRemoteAccess';
import { useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { bindLazySurfaceIntent } from '../lib/chunkPreloader';
import { isEmbedded } from '../lib/embed';
import { formatChord } from '../lib/shortcuts';
import { closeBotChat, useBotChatOpen } from './bots/botChatOpen';
import { Button } from './ui/Button';
import { Row } from './ui/Row';
import { Tooltip } from './ui/Tooltip';

function ProfileRow({ onNavigate }: { onNavigate?: () => void }) {
  const dispatch = useStoreDispatch();
  const { state } = useRemoteAccess();
  const profile = useKnownProfile(state?.profile);
  const botOpen = useBotChatOpen();
  const isProfileOpen = useStoreSelector((current) => current.mainView === 'profile');
  const active = !botOpen && isProfileOpen;
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => bindLazySurfaceIntent('profile', ref.current), []);
  const name = profile?.displayName ?? '';
  // Until the laptop first answers there is no one to show, and a stand-in
  // would flash before the real profile.
  let label = name;
  if (profile && !name) label = 'Profile';
  return (
    <Row
      ref={ref}
      icon={
        profile && <ProfileAvatar seed={profileSeed(profile)} photo={profile.photo} size={20} />
      }
      label={label}
      aria-label={name ? `Profile, ${name}` : 'Profile'}
      aria-current={active ? 'page' : undefined}
      active={active}
      onClick={() => {
        dispatch({ type: 'OPEN_PROFILE' });
        closeBotChat();
        onNavigate?.();
      }}
      className="min-w-0 flex-1"
    />
  );
}

/** The foot of the sidebar: your profile, and Settings beside it. */
export function SidebarAccount({ onNavigate }: { onNavigate?: () => void }) {
  const dispatch = useStoreDispatch();
  const chord = useStoreSelector((current) => current.shortcutBindings.openSettings);
  const settingsRef = useRef<HTMLButtonElement>(null);
  const hasProfile = !isEmbedded();
  useEffect(() => bindLazySurfaceIntent('settings', settingsRef.current), []);
  const openSettings = () => {
    dispatch({ type: 'TOGGLE_SETTINGS' });
    onNavigate?.();
  };

  if (!hasProfile) {
    return (
      <Row
        ref={settingsRef}
        icon={<Settings className="size-icon-md" />}
        label="Settings"
        onClick={openSettings}
        className="min-w-0 flex-1"
      />
    );
  }
  return (
    <>
      <ProfileRow onNavigate={onNavigate} />
      <Tooltip label={`Settings ${formatChord(chord)}`}>
        <Button
          ref={settingsRef}
          variant="ghost"
          icon={Settings}
          aria-label="Settings"
          onClick={openSettings}
        />
      </Tooltip>
    </>
  );
}
