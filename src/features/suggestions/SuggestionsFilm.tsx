import { AnimatePresence, motion } from 'framer-motion';
import { ArrowUp, MousePointer, Plus } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { Film } from '../../components/ui/Film';
import { Row } from '../../components/ui/Row';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { EASE_SMOOTH_OUT, SPRING, TRANSITION } from '../../lib/motion';
import { SuggestionMark } from './SuggestionLines';

type Beat = 'reply' | 'guess' | 'tab' | 'sent' | 'home' | 'reach' | 'hover' | 'brief';

const BEATS = [
  ['reply', 1_000],
  ['guess', 1_900],
  ['tab', 1_000],
  ['sent', 2_000],
  ['home', 1_700],
  ['reach', 600],
  ['hover', 500],
  ['brief', 4_400],
] as const;

const PROMPT = 'The calendar forgets my month when I go back.';
const GUESS = 'Yes, cover it with a test.';
const TASKS = ['Upgrade the design system', 'Finish the CSV export', 'Retry failed uploads'];
const BRIEF = [
  'Upgrade the design system.',
  'I brought this up last week in “Settings cleanup”. Buttons and menus still come in two sets of sizes.',
  'Ask me which direction I want first.',
];

const SHEET = { width: 440, height: 272 };
/** The composer: one row under a chat, a field on a new chat, and as tall as a brief needs. */
const COMPOSER = {
  chat: { top: 216, height: 44 },
  home: { top: 12, height: 100 },
  brief: { top: 12, height: 248 },
};
/** The first prompt and the space above it. */
const SCROLLED = 58;
const TRAVEL = { duration: 0.7, ease: EASE_SMOOTH_OUT };
const FADES = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { ...TRANSITION.move, delay: 0.25 } },
  exit: { opacity: 0, transition: TRANSITION.quick },
};

/** A guess taken with Tab, then a task from an earlier chat that opens as a whole prompt. */
export function SuggestionsFilm() {
  return (
    <Film<Beat> beats={BEATS} still="brief">
      {(beat) => <Scene beat={beat} />}
    </Film>
  );
}

function Scene({ beat }: { beat: Beat }) {
  const inChat = beat === 'reply' || beat === 'guess' || beat === 'tab' || beat === 'sent';
  const offersTasks = beat === 'home' || beat === 'reach' || beat === 'hover';
  let place: keyof typeof COMPOSER = 'home';
  if (inChat) place = 'chat';
  else if (beat === 'brief') place = 'brief';
  return (
    <div className="flex h-full items-center justify-center">
      <div className="relative" style={SHEET}>
        <div className="absolute inset-0 overflow-hidden rounded-lg bg-bg shadow-lg">
          <AnimatePresence initial={false}>
            {inChat && (
              <motion.div key="chat" {...FADES} className="absolute inset-x-0 top-0">
                <Conversation sent={beat === 'sent'} />
              </motion.div>
            )}
            {offersTasks && (
              <motion.div key="tasks" {...FADES} className="absolute inset-x-3 top-32">
                <SectionHeader title="Suggested" className="px-3" />
                {TASKS.map((task, index) => (
                  <motion.div
                    key={task}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ ...TRANSITION.move, delay: 0.35 + index * 0.08 }}
                  >
                    <Row
                      icon={<SuggestionMark tone="bg-link" />}
                      label={task}
                      labelClassName="text-secondary"
                      onClick={() => undefined}
                      className={cn(beat === 'hover' && index === 0 && 'before:bg-raised-hover')}
                    />
                  </motion.div>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
          <Composer beat={beat} place={place} />
        </div>
        <AnimatePresence>
          {(beat === 'guess' || beat === 'tab') && <TabKey key="tab" pressed={beat === 'tab'} />}
          {(beat === 'reach' || beat === 'hover' || beat === 'brief') && (
            <Pointer key="pointer" shown={beat !== 'brief'} />
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

function Conversation({ sent }: { sent: boolean }) {
  return (
    // Sending scrolls the first prompt out of the top.
    <motion.div
      initial={false}
      animate={{ y: sent ? -SCROLLED : 0 }}
      transition={TRAVEL}
      className="flex flex-col items-start gap-4 p-4 text-prose text-primary"
    >
      <Prompt>{PROMPT}</Prompt>
      <p>Fixed. It keeps the month you were on. Want me to cover it with a test?</p>
      {sent && (
        <>
          <Prompt>{GUESS}</Prompt>
          <motion.p
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ ...TRANSITION.move, delay: 0.5 }}
            className="text-body"
          >
            <span className="shimmer-text">Working</span>
          </motion.p>
        </>
      )}
    </motion.div>
  );
}

function Prompt({ children }: { children: string }) {
  return (
    <motion.p
      initial={{ opacity: 0, y: 72, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={SPRING.panel}
      className="self-end rounded-lg bg-prompt-bubble px-4 py-2.5"
    >
      {children}
    </motion.p>
  );
}

function Composer({ beat, place }: { beat: Beat; place: keyof typeof COMPOSER }) {
  const holdsGuess = beat === 'guess' || beat === 'tab';
  const isWritten = beat === 'tab' || beat === 'brief';
  return (
    <motion.div
      initial={false}
      animate={COMPOSER[place]}
      transition={TRAVEL}
      className="absolute inset-x-3 rounded-lg bg-elevated"
    >
      <motion.div
        initial={false}
        animate={place === 'chat' ? { x: 44, y: 10 } : { x: 16, y: 14 }}
        transition={TRAVEL}
        className="absolute inset-x-0 top-0 pr-8 text-prose"
      >
        <AnimatePresence mode="wait" initial={false}>
          {holdsGuess && (
            <motion.span
              key="guess"
              {...FADES}
              className={cn(
                'transition-colors duration-fast',
                isWritten ? 'text-primary' : 'text-muted',
              )}
            >
              {GUESS}
            </motion.span>
          )}
          {!holdsGuess && beat !== 'brief' && (
            <motion.span key="empty" {...FADES} className="text-muted/50">
              What would you like to work on?
            </motion.span>
          )}
          {beat === 'brief' && (
            <motion.div key="brief" {...FADES} className="flex flex-col gap-3 pr-4 text-primary">
              {BRIEF.map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
      <div className="absolute bottom-1.5 left-1.5">
        <Button variant="ghost" icon={Plus} aria-label="Add" />
      </div>
      <div className="absolute bottom-1.5 right-1.5">
        <Button
          variant="primary"
          shape="round"
          icon={ArrowUp}
          aria-label="Send"
          disabled={!isWritten}
        />
      </div>
    </motion.div>
  );
}

function TabKey({ pressed }: { pressed: boolean }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: pressed ? 4 : 0, scale: pressed ? 0.94 : 1 }}
      exit={{ opacity: 0, y: 12, transition: TRANSITION.quick }}
      transition={SPRING.press}
      className="absolute -bottom-6 -left-6 flex h-control-md w-16 items-center justify-center rounded-lg bg-raised text-body-strong text-primary shadow-lg"
    >
      Tab
    </motion.div>
  );
}

function Pointer({ shown }: { shown: boolean }) {
  return (
    <motion.div
      initial={{ opacity: 0, x: 380, y: 300 }}
      animate={{ opacity: shown ? 1 : 0, x: 196, y: 172 }}
      exit={{ opacity: 0 }}
      transition={TRAVEL}
      className="absolute left-0 top-0 text-primary"
    >
      <MousePointer className="size-icon-md fill-current drop-shadow-md" />
    </motion.div>
  );
}
