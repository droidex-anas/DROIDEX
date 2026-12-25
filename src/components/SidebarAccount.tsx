import { useEffect, useRef } from 'react';
import { Settings } from '@droidex/icons';
import { ProfileAvatar, profileSeed } from '../features/profile/ProfileAvatar';
import { useRemoteAccess } from '../features/remote/useRemoteAccess';
import { useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { bindLazySurfaceIntent } from '../lib/chunkPreloader';
import { isRemoteClient } from '../lib/desktop';
import { isEmbedded } from '../lib/embed';
import { formatChord } from '../lib/shortcuts';
import { closeBotChat } from './bots/botChatOpen';
import { Button } from './ui/Button';
import { Row } from './ui/Row';
import { Tooltip } from './ui/Tooltip';

function ProfileRow({ onNavigate }: { onNavigate?: () => void }) {
  const dispatch = useStoreDispatch();
  const { state } = useRemoteAccess();
  const active = useStoreSelector((current) => current.mainView === 'profile');
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => bindLazySurfaceIntent('profile', ref.current), []);
  const profile = state?.profile ?? { displayName: '', username: '' };
  return (
    <Row
      ref={ref}
      icon={<ProfileAvatar seed={profileSeed(profile)} size={20} />}
      label={profile.displayName || 'Profile'}
      aria-label={profile.displayName ? `Profile, ${profile.displayName}` : 'Profile'}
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

/**
 * The foot of the sidebar: your profile, and Settings beside it. The usage
 * ledger lives on the laptop, so a paired browser has Settings alone.
 */
export function SidebarAccount({ onNavigate }: { onNavigate?: () => void }) {
  const dispatch = useStoreDispatch();
  const chord = useStoreSelector((current) => current.shortcutBindings.openSettings);
  const settingsRef = useRef<HTMLButtonElement>(null);
  const hasProfile = !isRemoteClient() && !isEmbedded();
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
