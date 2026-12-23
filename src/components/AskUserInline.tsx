import { useEffect, useReducer, useRef, type KeyboardEvent } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { PenLine } from '@droidex/icons';
import { useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { respondQuestion } from '../lib/commands';
import type { QuestionAnswer, SessionQuestion } from '@droidex/protocol';
import { ActivityStatusGlyph } from './ActivityStatusGlyph';
import { inlineCardMotion, type InlineCardMotion } from './inlineCardMotion';
import { Button } from './ui/Button';
import { ChoiceRow, handleChoiceKeys } from './ui/Choice';
import { cn } from './ui/cn';
import {
  answerFor,
  canAdvance,
  createStepper,
  isLastStep,
  stepperReducer,
  submissionAnswers,
} from './askUserStepper';
import { EASE_SMOOTH_OUT } from '../lib/motion';

// The question a chat is waiting on, drawn in the composer's slot: the main
// composer owns its surface there, and the other hosts draw it as their own
// docked card. Questions are session-scoped and queue per session: the oldest
// is the one on screen for the chat given, and other sessions signal via the
// sidebar.
export type QuestionSurface = 'card' | 'composer';

export default function AskUserInline({
  appSessionId,
  className,
  surface = 'card',
}: {
  appSessionId: string;
  /** Layout only: the gap a host leaves under the card. */
  className?: string;
  /** Whether the card draws its own docked surface or renders inside the composer's. */
  surface?: QuestionSurface;
}) {
  const dispatch = useStoreDispatch();
  const question = useStoreSelector((current) => current.pendingQuestions[appSessionId]?.[0]);

  // A request without questions cannot be answered; cancel it so the pending
  // interaction settles instead of wedging the composer. A refused send (full
  // offline queue) retries, because nothing else ever settles this request.
  useEffect(() => {
    if (question?.questions.length !== 0) return;
    let settled = false;
    const cancel = () => {
      if (settled) return true;
      if (!respondQuestion(question.appSessionId, question.requestId, true, [])) return false;
      settled = true;
      dispatch({
        type: 'CLEAR_QUESTION',
        appSessionId: question.appSessionId,
        requestId: question.requestId,
      });
      return true;
    };
    if (cancel()) return;
    const retry = setInterval(() => {
      if (cancel()) clearInterval(retry);
    }, 1000);
    return () => {
      clearInterval(retry);
    };
  }, [question, dispatch]);

  if (!question || question.questions.length === 0) return null;

  const settle = (cancelled: boolean, answers: QuestionAnswer[]) => {
    if (!respondQuestion(question.appSessionId, question.requestId, cancelled, answers)) return;
    dispatch({
      type: 'CLEAR_QUESTION',
      appSessionId: question.appSessionId,
      requestId: question.requestId,
    });
  };

  // Keyed by request so a new request mounts a fresh card instead of carrying
  // the previous step and answers into its first render. It leaves without an
  // exit, because the composer's field takes its place in the same frame.
  return (
    <QuestionCard
      key={question.requestId}
      question={question}
      className={className}
      surface={surface}
      onAnswer={(answers) => {
        settle(false, answers);
      }}
      onCancel={() => {
        settle(true, []);
      }}
    />
  );
}

// The own-words row lines up with the lettered rows above it.
const OWN_WORDS_ROW =
  'flex w-full cursor-text items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors duration-150';

// Inside the composer the surrounding field is already in place; only the
// question's content fades in. Other hosts use the shared card entry motion.
function composerFieldMotion(reduceMotion: boolean | null): InlineCardMotion {
  if (reduceMotion) return inlineCardMotion(true);
  return {
    initial: { opacity: 0 },
    animate: { opacity: 1 },
    exit: { opacity: 0 },
    transition: { duration: 0.15, ease: EASE_SMOOTH_OUT },
  };
}

function StepDots({
  total,
  current,
  answered,
}: {
  total: number;
  current: number;
  answered: boolean[];
}) {
  return (
    <div className="ml-auto flex shrink-0 items-center gap-2">
      <span className="text-caption tabular-nums text-muted">
        {current + 1} of {total}
      </span>
      <div className="flex items-center gap-1" aria-hidden="true">
        {answered.map((isAnswered, step) => (
          <span
            key={step}
            className={cn(
              'h-1.5 rounded-full transition-all duration-200 motion-reduce:transition-none',
              step === current ? 'w-4 bg-text' : 'w-1.5',
              step !== current && (isAnswered ? 'bg-muted' : 'bg-muted/40'),
            )}
          />
        ))}
      </div>
    </div>
  );
}

// The spinner hides Submit's label while the answer sends, so the button names
// itself and reads as unavailable. It keeps focus; next() ignores repeat clicks.
function sendingProps(busy: boolean | undefined) {
  return busy === true ? { 'aria-label': 'Sending answer', 'aria-disabled': true } : {};
}

// One ask-user request as a stepper: a row per option plus a type-your-own row,
// Back/Next across questions, Submit on the last one. Answers are held per
// question, so stepping back and forward never loses one.
export function QuestionCard({
  question,
  className,
  surface = 'card',
  busy,
  onAnswer,
  onCancel,
}: {
  question: SessionQuestion;
  className?: string;
  surface?: QuestionSurface;
  /** The answer is on its way: Submit shows it and sends nothing more. */
  busy?: boolean;
  onAnswer: (answers: QuestionAnswer[]) => void;
  /** Offers Dismiss and Escape; a host that cannot cancel the question leaves it out. */
  onCancel?: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const total = question.questions.length;
  const [stepper, dispatchStep] = useReducer(stepperReducer, total, createStepper);
  const cardRef = useRef<HTMLDivElement>(null);

  const step = stepper.current;
  const q = question.questions[step];
  const multiSelect = q.multiSelect ?? false;
  const isLast = isLastStep(stepper);
  const held = answerFor(stepper, q.index);
  const advanceEnabled = canAdvance(stepper, q.index);
  const inComposer = surface === 'composer';
  const textInset = inComposer ? 'px-3' : 'px-4';
  const optionsInset = inComposer ? 'px-1' : 'px-2';
  const actionsInset = inComposer ? 'px-2.5' : 'px-3';

  // The letter keys answer once the card holds focus. It takes focus only from
  // nothing or from its own host (the composer it replaced), never from
  // something else the user is typing in.
  useEffect(() => {
    const card = cardRef.current;
    const focused = document.activeElement;
    if (!card) return;
    if (!focused || focused === document.body || card.parentElement?.contains(focused)) {
      card.focus({ preventScroll: true });
    }
  }, []);

  const pick = (option: string) => {
    dispatchStep({ type: 'pickOption', questionIndex: q.index, option, multiSelect });
  };

  const next = () => {
    if (!advanceEnabled || busy) return;
    if (isLast) onAnswer(submissionAnswers(question.questions, stepper));
    else dispatchStep({ type: 'forward' });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && onCancel) {
      // The hosts close their own surface on Escape; here it only backs out of the question.
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.target instanceof HTMLInputElement && event.key === 'Enter') {
      if (!event.shiftKey && !event.nativeEvent.isComposing) {
        event.preventDefault();
        next();
        // The next question starts on its options, where the letter keys pick.
        cardRef.current?.focus({ preventScroll: true });
      }
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    // A focused row or button takes Enter as its own click.
    if (event.key === 'Enter' && event.target === event.currentTarget) {
      event.preventDefault();
      next();
      return;
    }
    handleChoiceKeys(event);
  };

  return (
    <motion.div
      ref={cardRef}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      {...(inComposer ? composerFieldMotion(reduceMotion) : inlineCardMotion(reduceMotion))}
      className={cn('outline-none', inComposer ? '' : 'rounded-lg bg-surface shadow-sm', className)}
    >
      <div className={cn('flex items-center gap-2 pt-3', textInset)}>
        <ActivityStatusGlyph status="input" decorative />
        <span className="min-w-0 truncate text-label text-secondary">
          {q.header ?? 'Waiting for your answer'}
        </span>
        {total > 1 && (
          <StepDots
            total={total}
            current={step}
            answered={question.questions.map((each) => canAdvance(stepper, each.index))}
          />
        )}
      </div>

      <div
        className={cn('pt-1.5 text-body-strong text-pretty text-primary break-words', textInset)}
      >
        {q.question}
      </div>
      {multiSelect && (
        <div className={cn('pt-0.5 text-caption text-muted', textInset)}>Choose any that apply</div>
      )}

      <div className={cn('pt-1.5', optionsInset)}>
        {q.options.map((opt, i) => (
          <ChoiceRow
            key={`${opt.label}-${String(i)}`}
            index={i}
            label={opt.label}
            description={opt.description}
            picked={held.selected.includes(opt.label)}
            onClick={() => {
              pick(opt.label);
            }}
          />
        ))}

        <label
          className={cn(
            OWN_WORDS_ROW,
            held.typing ? 'bg-elevated' : 'hover:bg-elevated focus-within:bg-elevated',
          )}
        >
          <span className="flex size-icon-md shrink-0 items-center justify-center text-muted">
            <PenLine className="size-icon-sm" />
          </span>
          <input
            data-choice-custom
            type="text"
            value={held.custom}
            onFocus={() => {
              dispatchStep({ type: 'openCustomAnswer', questionIndex: q.index });
            }}
            onChange={(e) => {
              dispatchStep({
                type: 'typeAnswer',
                questionIndex: q.index,
                value: e.target.value,
                multiSelect,
              });
            }}
            placeholder="Something else"
            aria-label="Something else"
            className="min-w-0 flex-1 bg-transparent text-body text-primary placeholder:text-muted outline-none"
          />
        </label>
      </div>

      <div className={cn('flex items-center gap-1 pb-2.5 pt-1.5', actionsInset)}>
        {step > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              dispatchStep({ type: 'back' });
            }}
          >
            Back
          </Button>
        )}
        <div className="ml-auto flex items-center gap-1">
          {onCancel && (
            <Button variant="ghost" size="sm" onClick={onCancel}>
              Dismiss
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            onClick={next}
            disabled={!advanceEnabled}
            loading={busy === true}
            {...sendingProps(busy)}
          >
            {isLast ? 'Submit' : 'Next'}
          </Button>
        </div>
      </div>
    </motion.div>
  );
}
