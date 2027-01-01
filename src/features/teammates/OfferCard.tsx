import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { BotAvatar } from '../../components/bots/BotAvatar';
import { BotCard } from '../../components/bots/kit/BotCard';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { Collapse } from '../../components/ui/Collapse';
import { useStoreSelector } from '../../hooks/useStore';
import { TRANSITION } from '../../lib/motion';
import { useChoice } from './client';
import type { Offer } from './offer';
import { OfferChats, type SeenIn } from './OfferChats';
import { OfferFit } from './OfferFit';
import { helloOf } from './hello';
import { chatsByTeammate } from './sessionIndex';
import { Starters } from './Starters';

type OpenStep = 'offer' | 'reading' | 'ready';
export type OfferStep = OpenStep | 'added' | 'removed' | 'declined';
export type OfferAnswer = 'setUp' | 'stop' | 'notNow' | 'undo';

const FACE_PX = 64;
const SMALL_FACE_PX = 28;

const isOpen = (step: OfferStep): step is OpenStep =>
  step === 'offer' || step === 'reading' || step === 'ready';

/** What reactions on the card's own face are sent to. */
export const offerFace = (teammateId: string) => `offer:${teammateId}`;

/**
 * A teammate an agent offers: one card that goes through its steps in place, so
 * the face, the name and the buttons stay where they are while the rest folds.
 */
export function OfferCard({
  offer,
  step,
  chats = [],
  start,
  addLabel,
  declinedNote,
  tell,
  actions,
  onAsk,
  onAnswer,
  onAdd,
  onOpen,
}: {
  offer: Offer;
  step: OfferStep;
  /** Where the need for it was seen. */
  chats?: readonly SeenIn[];
  /** What it does first, when what the user asked for waits for it. */
  start?: string;
  addLabel: string;
  /** What saying no means, after the line that says it. */
  declinedNote?: string;
  /** The row that takes the user's own words, under the habits. */
  tell?: ReactNode;
  /** Between adding it and saying no. */
  actions?: ReactNode;
  /** Sends it one of the first questions it brings, once it is added. */
  onAsk: (request: string) => void;
  onAnswer: (answer: OfferAnswer) => Promise<void> | void;
  onAdd: () => Promise<void>;
  onOpen: () => void;
}) {
  const { id, name, about, look, starters = [] } = offer.teammate;
  const hasWorked = useStoreSelector(({ sessions }) => chatsByTeammate(sessions, id).length > 0);
  const [asked, setAsked] = useState(false);
  // Asked for from the start, so its name is there before its row opens.
  const choice = useChoice(offer.teammate, !isOpen(step));
  // What folds away stays what it was, so it neither empties nor jumps on its way.
  const [body, setBody] = useState<OpenStep>(isOpen(step) ? step : 'ready');
  if (isOpen(step) && step !== body) setBody(step);
  const root = useRef<HTMLDivElement>(null);
  useKeepFocus(root, asked ? 'asked' : step);
  // One press at a time. A button disabled meanwhile would lose the keyboard's place.
  const pressed = useRef(false);
  const press = async (act: () => Promise<void> | void) => {
    if (pressed.current) return;
    pressed.current = true;
    try {
      await act();
    } finally {
      pressed.current = false;
    }
  };
  const answer = (which: OfferAnswer) => () => void press(() => onAnswer(which));
  const added = step === 'added';
  const removed = step === 'removed';
  const declined = step === 'declined';
  const muted = declined || removed;
  const hue = `var(--bot-${look.hue})`;
  // Until it has something to do.
  const isNew = added && !start && !asked && !hasWorked;

  return (
    <BotCard label={`Teammate: ${name}`}>
      <div ref={root} tabIndex={-1} className="outline-none">
        <div
          aria-hidden="true"
          style={{
            backgroundImage: `radial-gradient(60% 100% at 74px 20px, color-mix(in oklab, ${hue} 26%, transparent), transparent 70%)`,
          }}
          className={cn(
            'pointer-events-none absolute inset-x-0 top-0 h-36 transition-opacity duration-fast ease-out',
            muted && 'opacity-0',
          )}
        />
        <p className="sr-only" aria-live="polite">
          {SAYS[step]}
        </p>
        <header
          className={cn(
            'relative flex items-center px-5 transition-all duration-fast ease-smooth-out',
            muted ? 'gap-3' : 'gap-4 py-2.5',
          )}
        >
          <Face offer={offer} step={step} />
          <div className="min-w-0 flex-1">
            <Collapse open={!muted}>
              <h3 className="truncate pr-20 text-heading text-primary">{name}</h3>
              <Collapse open={!added}>
                <p className="text-pretty pt-0.5 text-body text-secondary">{about}</p>
              </Collapse>
              <Collapse open={added}>
                <p className="text-pretty pr-20 pt-0.5 text-body text-secondary">
                  On your team.{' '}
                  {isNew ? (
                    <button
                      type="button"
                      onClick={answer('undo')}
                      className="inline-link text-muted hover:text-primary"
                    >
                      Undo
                    </button>
                  ) : (
                    <>Tag it anywhere with @{name}.</>
                  )}
                </p>
              </Collapse>
            </Collapse>
            <Collapse open={muted}>
              <p className={cn('text-pretty text-body text-muted', declined && 'pr-20')}>
                {removed ? (
                  `${name} is no longer on your team.`
                ) : (
                  <>
                    No {name} for now. {declinedNote}
                  </>
                )}
              </p>
            </Collapse>
          </div>
          <AnimatePresence initial={false}>
            {(added || declined) && (
              <motion.div
                key={step}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, transition: { ...TRANSITION.move, delay: 0.1 } }}
                exit={{ opacity: 0, transition: TRANSITION.close }}
                className="absolute inset-y-0 right-5 flex items-center"
              >
                {added ? (
                  <Button onClick={onOpen}>Open</Button>
                ) : (
                  <Button size="sm" onClick={answer('undo')}>
                    Undo
                  </Button>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </header>
        <Collapse open={isOpen(step)}>
          <Collapse open={body !== 'ready'}>
            <OfferChats chats={chats} reading={body === 'reading'} />
          </Collapse>
          <Collapse open={body === 'ready'}>
            <OfferFit offer={offer} choice={choice} tell={tell} />
          </Collapse>
          {start && (
            <p className="text-pretty px-5 pt-3 text-body text-secondary">
              <span className="text-muted">First: </span>
              {start}
            </p>
          )}
          <footer className="grid px-5 pb-2.5 pt-4">
            <AnimatePresence initial={false}>
              <motion.div
                key={body}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, transition: { ...TRANSITION.move, delay: 0.06 } }}
                exit={{ opacity: 0, pointerEvents: 'none', transition: TRANSITION.close }}
                className="col-start-1 row-start-1 flex min-w-0 items-center gap-2"
              >
                {body === 'offer' && (
                  <>
                    <Button variant="primary" onClick={answer('setUp')}>
                      Set it up
                    </Button>
                    <NotNow onPress={answer('notNow')} />
                  </>
                )}
                {body === 'reading' && (
                  <Button
                    onClick={({ detail }) => {
                      // It stands where Set it up was, so the second click of two lands on it.
                      if (detail < 2) answer('stop')();
                    }}
                  >
                    Stop
                  </Button>
                )}
                {body === 'ready' && (
                  <>
                    <Button variant="primary" shrinkable onClick={() => void press(onAdd)}>
                      {addLabel}
                    </Button>
                    {actions}
                    <NotNow onPress={answer('notNow')} />
                  </>
                )}
              </motion.div>
            </AnimatePresence>
          </footer>
        </Collapse>
        <Collapse open={isNew}>
          <div className="px-5 pb-2.5 pt-1">
            <p className="text-pretty text-prose text-primary">{helloOf(offer.teammate)}</p>
            <Starters
              starters={starters}
              onPick={(request) => {
                setAsked(true);
                onAsk(request);
              }}
              className="pt-3"
            />
          </div>
        </Collapse>
      </div>
    </BotCard>
  );
}

const SAYS: Record<OfferStep, string> = {
  offer: '',
  reading: 'Reading how you work',
  ready: 'Ready to add',
  added: 'On your team',
  removed: 'No longer on your team',
  declined: 'Not now',
};

/** The button pressed goes away with what it was for. The keyboard then stays on the card, at its top. */
function useKeepFocus(root: RefObject<HTMLDivElement | null>, shows: string) {
  const shown = useRef(shows);
  useLayoutEffect(() => {
    if (shown.current === shows) return;
    shown.current = shows;
    if (root.current?.contains(document.activeElement)) root.current.focus({ preventScroll: true });
  }, [root, shows]);
}

/** It shrinks into the line that is left of a card turned down, and sleeps there. */
function Face({ offer: { teammate }, step }: { offer: Offer; step: OfferStep }) {
  const asleep = step === 'declined' || step === 'removed';
  const size = asleep ? SMALL_FACE_PX : FACE_PX;
  let mood: 'idle' | 'working' | 'asleep' = 'idle';
  if (step === 'reading') mood = 'working';
  if (asleep) mood = 'asleep';
  return (
    <span
      style={{ width: size, height: size }}
      className="shrink-0 transition-all duration-fast ease-smooth-out"
    >
      <span
        style={{ transform: `scale(${String(size / FACE_PX)})` }}
        className="flex origin-top-left transition-transform duration-fast ease-smooth-out"
      >
        <BotAvatar
          look={teammate.look}
          mood={mood}
          size={FACE_PX}
          botId={offerFace(teammate.id)}
          badge={false}
          interactive
        />
      </span>
    </span>
  );
}

function NotNow({ onPress }: { onPress: () => void }) {
  return (
    <Button variant="ghost" onClick={onPress}>
      Not now
    </Button>
  );
}
