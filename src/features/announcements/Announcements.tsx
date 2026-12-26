import { lazy, useEffect, useRef, useState, type ComponentType } from 'react';
import { LazyBoundary } from '../../components/ui/LazyBoundary';
import { useStoreSelector } from '../../hooks/useStore';
import { useBotStatus } from '../../components/bots/botStatus';
import { useSignInBrowsers } from '../../lib/signIns';
import { useRemoteAccess } from '../remote/useRemoteAccess';
import { rememberSeen, wasSeen } from './seenAnnouncements';
import { whenYouPause } from './whenYouPause';

type AnnouncementId = 'bot' | 'sign-ins' | 'suggestions' | 'remote-launch';

const ANNOUNCEMENTS: Record<AnnouncementId, ComponentType<{ onClose: () => void }>> = {
  bot: lazy(() => import('../../components/bots/welcome/BotLaunch')),
  'sign-ins': lazy(() => import('../sign-ins/SignInsAnnouncement')),
  suggestions: lazy(() => import('../suggestions/SuggestionsAnnouncement')),
  'remote-launch': lazy(() => import('../remote/RemoteAnnouncement')),
};

/**
 * What is new in DROIDEX, newest first: one a launch, each once ever, and only
 * for people who do not use it yet. It waits until nobody is in the middle of
 * something. A launch that ran setup announces nothing, and neither does the
 * one in which the Bot introduces itself.
 */
export function Announcements({ afterSetup }: { afterSetup: boolean }) {
  const { state: remote } = useRemoteAccess();
  const bot = useBotStatus();
  const browsers = useSignInBrowsers();
  const isNew: Record<AnnouncementId, boolean> = {
    bot: bot.loaded && !bot.met,
    // `ImportSignInsDialog` marks it seen, as whoever used it knows it.
    'sign-ins': Boolean(browsers?.length),
    suggestions: useStoreSelector((state) => state.suggestionSettings?.predictions === false),
    'remote-launch': remote?.profile.username === '',
  };
  const settingsOpen = useStoreSelector((state) => state.settingsOpen);
  const isOver = useRef(!wasSeen('bot-welcome'));
  const [shown, setShown] = useState<AnnouncementId | null>(null);
  const next = (['bot', 'sign-ins', 'suggestions', 'remote-launch'] as const).find(
    (id) => isNew[id] && !wasSeen(id),
  );

  useEffect(() => {
    if (afterSetup) isOver.current = true;
    if (isOver.current || settingsOpen || !next) return;
    return whenYouPause(() => {
      isOver.current = true;
      rememberSeen(next);
      setShown(next);
    });
  }, [afterSetup, next, settingsOpen]);

  if (!shown) return null;
  const Announcement = ANNOUNCEMENTS[shown];
  return (
    <LazyBoundary>
      <Announcement
        onClose={() => {
          setShown(null);
        }}
      />
    </LazyBoundary>
  );
}
