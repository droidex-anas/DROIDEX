import { lazy, Suspense, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { bot, useBot } from '../../../features/bot/bot';
import { getLocalStorage } from '../../../lib/localStorage';
import { SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { closeBotChat, isBotChatOpen, openBotChat, useBotChatOpen } from '../botChatOpen';
import { readBotStatus, useBotStatus } from '../botStatus';
import { cn } from '../../ui/cn';
import { setBotUi, useBotUi } from '../chat/botUi';
import { sidebarRow } from './flight';
import { SpeechTail } from './SpeechTail';

const loadSteps = () => import('./BotWelcome');
const BotWelcome = lazy(loadSteps);
const WelcomeFilm = lazy(() => import('./film/WelcomeFilm'));
const BotLaunch = lazy(() => import('./BotLaunch'));

const SEEN_KEY = 'droidex-bot-welcome-seen';
const FILM_SEEN_KEY = 'droidex-bot-film-seen';
const LAUNCH_SEEN_KEY = 'droidex-bot-launch-seen';
const NOTE_MS = 4200;

function seen(key: string): boolean {
  return Boolean(getLocalStorage()?.getItem(key));
}

function rememberSeen(key: string) {
  try {
    getLocalStorage()?.setItem(key, '1');
  } catch {
    // Storage is full or denied: it shows again next launch.
  }
}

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
    rememberSeen(FILM_SEEN_KEY);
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
                rememberSeen(SEEN_KEY);
                setBotUi({ welcome: null, meetAgain: false });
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
              setBotUi({ welcome: 'steps' });
            }}
          />
        )}
      </Suspense>
    </>
  );
}

/** You have words in the field you are in. */
function isWriting(): boolean {
  const field = document.activeElement;
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
    return field.value !== '';
  // The composers draw their placeholder inside the field.
  return (
    field instanceof HTMLElement &&
    field.isContentEditable &&
    field.innerText.trim() !== '' &&
    !field.querySelector('.cm-placeholder')
  );
}

/** Waits until you have pressed nothing for a few seconds and are not in the middle of writing. */
function whenYouPause(then: () => void): () => void {
  const timer = setInterval(() => {
    if (navigator.userActivation.isActive || isWriting()) return;
    clearInterval(timer);
    then();
  }, 1000);
  return () => {
    clearInterval(timer);
  };
}

function tellOfLaunch() {
  if (isBotChatOpen() || readBotStatus().met) return;
  rememberSeen(LAUNCH_SEEN_KEY);
  setBotUi({ launch: true });
}

/**
 * Meeting the bot over the whole app: by itself on the first launch, and
 * whenever you watch its film. Otherwise you meet it in its own pane. If you
 * left it for later, the next launch tells you about it once.
 */
export function BotWelcomeLayer() {
  const open = useBotChatOpen();
  const { met } = useBotStatus();
  const { welcome, meetAgain, launch } = useBotUi();
  const [leaving, setLeaving] = useState(false);
  const [waits, setWaits] = useState(false);
  const covers = open && welcome !== null && (!met || meetAgain);

  useEffect(() => {
    if (readBotStatus().met) return;
    if (seen(SEEN_KEY)) {
      if (!seen(LAUNCH_SEEN_KEY)) return whenYouPause(tellOfLaunch);
      return;
    }
    const film = !prefersReducedMotion() && !seen(FILM_SEEN_KEY);
    setBotUi({ welcome: film ? 'film' : 'steps' });
    openBotChat();
  }, []);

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
    rememberSeen(SEEN_KEY);
    if (met) setBotUi({ welcome: null, meetAgain: false });
    else {
      // What you were doing comes back first, and the bot flies to its row over it.
      setLeaving(true);
      closeBotChat();
    }
  };
  const onLeft = () => {
    setLeaving(false);
    setBotUi({ welcome: null });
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
      <Suspense fallback={null}>{launch && <BotLaunch />}</Suspense>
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
      className="bot-welcome-waits pointer-events-none fixed z-50 rounded-xl bg-elevated px-4 py-2 text-body-lg text-primary shadow-lg"
    >
      I’ll be right here when you’re ready.
      <SpeechTail className="fill-elevated" />
    </motion.p>
  );
}
