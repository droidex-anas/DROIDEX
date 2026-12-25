import { lazy, useEffect, useRef, useState, type ComponentType } from 'react';
import { LazyBoundary } from '../../components/ui/LazyBoundary';
import { useStoreSelector } from '../../hooks/useStore';
import { holdsWords } from '../../lib/holdsWords';
import { useRemoteAccess } from '../remote/useRemoteAccess';
import { rememberSeen, wasSeen } from './seenAnnouncements';

type AnnouncementId = 'suggestions' | 'remote-launch';

const ANNOUNCEMENTS: Record<AnnouncementId, ComponentType<{ onClose: () => void }>> = {
  suggestions: lazy(() => import('../suggestions/SuggestionsAnnouncement')),
  'remote-launch': lazy(() => import('../remote/RemoteAnnouncement')),
};

/**
 * What is new in DROIDEX, newest first: one a launch, each once ever, and only
 * for people who do not use it yet. It waits until nobody is in the middle of
 * something. A launch that ran setup announces nothing.
 */
export function Announcements({ afterSetup }: { afterSetup: boolean }) {
  const { state: remote } = useRemoteAccess();
  const isNew: Record<AnnouncementId, boolean> = {
    suggestions: useStoreSelector((state) => state.suggestionSettings?.predictions === false),
    'remote-launch': remote?.profile.username === '',
  };
  const settingsOpen = useStoreSelector((state) => state.settingsOpen);
  const isOver = useRef(false);
  const [shown, setShown] = useState<AnnouncementId | null>(null);
  const next = (['suggestions', 'remote-launch'] as const).find((id) => isNew[id] && !wasSeen(id));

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

const QUIET_SECONDS = 5;

/** Waits until nobody has been in the middle of something for a few seconds. */
function whenYouPause(then: () => void): () => void {
  let quiet = 0;
  const timer = setInterval(() => {
    quiet = isBusy() ? 0 : quiet + 1;
    if (quiet < QUIET_SECONDS) return;
    clearInterval(timer);
    then();
  }, 1_000);
  return () => {
    clearInterval(timer);
  };
}

function isBusy(): boolean {
  const focused = document.activeElement;
  return (
    navigator.userActivation.isActive ||
    holdsWords(focused) ||
    // What is pressed in a web page never reaches this one.
    focused?.tagName === 'WEBVIEW' ||
    document.querySelector('[aria-modal="true"]') !== null
  );
}
