import { lazy, Suspense, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { getLocalStorage } from '../../../lib/localStorage';
import { prefersReducedMotion } from '../../../lib/motion';
import { closeBotChat, openBotChat, useBotChatOpen } from '../botChatOpen';
import { botChatSnapshot, meetBot, useBotMet, type BotWelcomeChoices } from '../chat/chatStore';

const loadSteps = () => import('./BotWelcome');
const BotWelcome = lazy(loadSteps);
const WelcomeFilm = lazy(() => import('./film/WelcomeFilm'));

const SEEN_KEY = 'droidex-bot-welcome-seen';
const FILM_SEEN_KEY = 'droidex-bot-film-seen';

function rememberSeen(key: string) {
  try {
    getLocalStorage()?.setItem(key, '1');
  } catch {
    // Storage is full or denied: it shows again next launch.
  }
}

function skip() {
  rememberSeen(SEEN_KEY);
  closeBotChat();
}

function finish(choices: BotWelcomeChoices) {
  rememberSeen(SEEN_KEY);
  meetBot(choices);
}

/**
 * The welcome, with the film before its first step the one time it plays. The
 * film plays above the steps rather than inside them, so its last picture stays
 * until the bot beneath it has been drawn.
 */
function FirstMeeting() {
  const [film, setFilm] = useState<'playing' | 'landed' | 'over'>(() =>
    prefersReducedMotion() || getLocalStorage()?.getItem(FILM_SEEN_KEY) ? 'over' : 'playing',
  );
  const [filmed] = useState(film === 'playing');
  useEffect(() => {
    if (!filmed) return;
    rememberSeen(FILM_SEEN_KEY);
    void loadSteps();
  }, [filmed]);
  return (
    <>
      <Suspense fallback={null}>
        {film !== 'playing' && <BotWelcome awakeAlready={filmed} onSkip={skip} onFinish={finish} />}
      </Suspense>
      <Suspense fallback={null}>
        {film !== 'over' && (
          <WelcomeFilm
            landed={film === 'landed'}
            onLanded={() => {
              setFilm('landed');
            }}
            onOver={() => {
              setFilm('over');
            }}
          />
        )}
      </Suspense>
    </>
  );
}

/**
 * Meeting the bot, over the whole app: whenever its chat is open and you have
 * not met it yet, and by itself on the first launch.
 */
export function BotWelcomeLayer() {
  const open = useBotChatOpen();
  const met = useBotMet();
  const shown = open && !met;

  useEffect(() => {
    if (!botChatSnapshot().met && !getLocalStorage()?.getItem(SEEN_KEY)) openBotChat();
  }, []);

  // The app behind it is out of reach until it closes, and then gets its focus back.
  useEffect(() => {
    const app = document.getElementById('root');
    if (!shown || !app) return;
    const opener = document.activeElement;
    app.inert = true;
    return () => {
      app.inert = false;
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [shown]);

  return createPortal(
    <AnimatePresence>
      {shown && (
        <motion.div
          key="welcome"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' }}
          transition={{ duration: 0.35 }}
          className="fixed inset-0 z-50 bg-bg text-primary"
        >
          <FirstMeeting />
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
