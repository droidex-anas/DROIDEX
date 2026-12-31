import { lazy, Suspense, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { bot, useBot } from '../../../features/bot/bot';
import { rememberSeen, wasSeen } from '../../../features/announcements/seenAnnouncements';
import { whenYouPause } from '../../../features/announcements/whenYouPause';
import { composerDraftIsEmpty } from '../../../features/composer-drafts/composerDrafts';
import { activeDraftTileId } from '../../../features/tabs/tabNavigation';
import { useStoreSelector } from '../../../hooks/useStore';
import { SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import {
  closeBotChat,
  coverWithWelcome,
  isBotChatOpen,
  openBotChat,
  useBotChatOpen,
  useWelcomeCover,
} from '../botChatOpen';
import { useBotStatus } from '../botStatus';
import { cn } from '../../ui/cn';
import { sidebarRow } from './flight';
import { SpeechTail } from './SpeechTail';

const loadSteps = () => import('./BotWelcome');
const BotWelcome = lazy(loadSteps);
const WelcomeFilm = lazy(() => import('./film/WelcomeFilm'));

const NOTE_MS = 4200;

/**
 * The welcome, with the film before its first step. The film plays above the
 * steps rather than inside them, so its last picture stays until the bot
 * beneath it has been drawn.
 */
function FirstMeeting({
  film,
  leaving,
  onLeave,
  onLeft,
}: {
  film: boolean;
  leaving: boolean;
  onLeave: () => void;
  onLeft: () => void;
}) {
  const [landed, setLanded] = useState(false);
  const [begun, setBegun] = useState(!film);
  const [filmed] = useState(film);
  const snapshot = useBot((state) => state.snapshot);
  // The first time, this has Bot pick what it runs on, for you to agree with or change.
  useEffect(() => {
    bot.open().catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!film) return;
    rememberSeen('bot-film');
    void loadSteps();
  }, [film]);
  // The step mounts under the film, where nothing can take the focus yet.
  useEffect(() => {
    if (!film) document.getElementById('bot-welcome-title')?.focus({ preventScroll: true });
  }, [film]);
  return (
    <>
      <div inert={film}>
        <Suspense fallback={null}>
          {begun && snapshot && (
            <BotWelcome
              snapshot={snapshot}
              place="window"
              awakeAlready={filmed}
              leaving={leaving}
              onLeave={onLeave}
              onLeft={onLeft}
              onMet={() => {
                rememberSeen('bot-welcome');
                coverWithWelcome(null);
              }}
            />
          )}
        </Suspense>
      </div>
      <Suspense fallback={null}>
        {film && (
          <WelcomeFilm
            landed={landed}
            onLanded={() => {
              setLanded(true);
              setBegun(true);
            }}
            onOver={() => {
              setLanded(false);
              setBegun(true);
              coverWithWelcome('steps');
            }}
          />
        )}
      </Suspense>
    </>
  );
}

/**
 * Meeting the bot over the whole app: by itself on the first launch, once you
 * are not in the middle of something, and whenever you watch its film.
 * Otherwise you meet it in its own pane.
 */
export function BotWelcomeLayer() {
  const open = useBotChatOpen();
  const { met } = useBotStatus();
  const welcome = useWelcomeCover();
  const [leaving, setLeaving] = useState(false);
  const [waits, setWaits] = useState(false);
  const covers = open && welcome !== null && !met;
  // A new chat nothing was done with yet: by itself it covers nothing else.
  const isUntouched = useStoreSelector((state) => {
    const tile = activeDraftTileId(state);
    const draft = tile && state.composerDrafts[`draft:${tile}`];
    return tile !== null && !state.settingsOpen && (!draft || composerDraftIsEmpty(draft));
  });

  useEffect(() => {
    if (met) rememberSeen('bot-welcome');
    if (!isUntouched || wasSeen('bot-welcome')) return;
    return whenYouPause(() => {
      if (isBotChatOpen()) return;
      const film = !prefersReducedMotion() && !wasSeen('bot-film');
      coverWithWelcome(film ? 'film' : 'steps');
      openBotChat();
    });
  }, [met, isUntouched]);

  // The app behind it is out of reach until it closes, and then gets its focus back.
  useEffect(() => {
    const app = document.getElementById('root');
    if (!covers || !app) return;
    const opener = document.activeElement;
    app.inert = true;
    return () => {
      app.inert = false;
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [covers]);

  // What it says from its row goes by itself, or once you call it out again.
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(
      () => {
        setWaits(false);
      },
      open ? 0 : NOTE_MS,
    );
    return () => {
      clearTimeout(timer);
    };
  }, [waits, open]);

  const onLeave = () => {
    rememberSeen('bot-welcome');
    // What you were doing comes back first, and the bot flies to its row over it.
    setLeaving(true);
    closeBotChat();
  };
  const onLeft = () => {
    setLeaving(false);
    coverWithWelcome(null);
    setWaits(true);
  };

  return createPortal(
    <>
      <AnimatePresence>
        {(covers || leaving) && (
          <motion.div
            key="welcome"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, pointerEvents: 'none' }}
            transition={{ duration: 0.35 }}
            inert={leaving}
            className={cn('fixed inset-0 z-50 text-primary', leaving && 'pointer-events-none')}
          >
            <motion.div
              initial={false}
              animate={{ opacity: leaving ? 0 : 1 }}
              transition={{ duration: 0.35 }}
              className="absolute inset-0 bg-bg"
            />
            <FirstMeeting
              film={welcome === 'film'}
              leaving={leaving}
              onLeave={onLeave}
              onLeft={onLeft}
            />
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>{waits && !open && <WaitsHere key="waits" />}</AnimatePresence>
    </>,
    document.body,
  );
}

/** What it says from its row once you leave it for later. */
function WaitsHere() {
  const [at] = useState(() => sidebarRow()?.row.getBoundingClientRect());
  if (!at) return null;
  return (
    <motion.p
      role="status"
      initial={{ opacity: 0, x: -8, scale: 0.94 }}
      animate={{ opacity: 1, x: 0, scale: 1 }}
      exit={{ opacity: 0, transition: TRANSITION.close }}
      transition={SPRING.press}
      style={{ left: at.right + 14, top: at.top + at.height / 2 }}
      className="bot-welcome-waits bot-bubble-shape pointer-events-none fixed z-50 bg-elevated px-4 py-2 text-prose text-primary shadow-lg"
    >
      I’ll be right here when you’re ready.
      <SpeechTail className="fill-elevated" />
    </motion.p>
  );
}
