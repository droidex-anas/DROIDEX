import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, X } from '@droidex/icons';
import { useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { respondQuestion } from '../lib/commands';
import type { QuestionAnswer, SessionQuestion } from '@droidex/protocol';
import { ActivityStatusGlyph } from './ActivityStatusGlyph';
import { inlineCardMotion, type InlineCardMotion } from './inlineCardMotion';
import { Button } from './ui/Button';
import { ChoiceRow, handleChoiceKeys } from './ui/Choice';
import { cn } from './ui/cn';
import { Collapse } from './ui/Collapse';
import { Input } from './ui/Field';
import {
  answerFor,
  canAdvance,
  createStepper,
  stepperReducer,
  submissionAnswers,
  type StepperAction,
  type StepperState,
} from './askUserStepper';
import { EASE_SMOOTH_OUT } from '../lib/motion';

// The question a chat is waiting on, drawn in the composer's slot: the main
// composer owns its surface there, and the other hosts draw it as their own
// docked card. One the agent asked while working is always a docked card, so
// the composer stays free. Questions are session-scoped: the oldest comes first,
// the pager reaches the others, and other sessions signal via the sidebar.
export type QuestionSurface = 'card' | 'composer';

export default function AskUserInline({
  appSessionId,
  className,
  surface = 'card',
  whileWorking = false,
}: {
  appSessionId: string;
  /** Layout only: the gap a host leaves under the card. */
  className?: string;
  /** Whether the card draws its own docked surface or renders inside the composer's. */
  surface?: QuestionSurface;
  /** Show the questions the agent asked while working instead of those it stopped for. */
  whileWorking?: boolean;
}) {
  const dispatch = useStoreDispatch();
  const all = useStoreSelector((current) => current.pendingQuestions[appSessionId]);
  const questions = all?.filter((asked) => Boolean(asked.whileWorking) === whileWorking);
  const [shownId, setShownId] = useState<string>();
  const at = Math.max(0, questions?.findIndex((asked) => asked.requestId === shownId) ?? 0);
  const question = questions?.[at];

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

  if (!questions || !question || question.questions.length === 0) return null;

  const settle = (cancelled: boolean, answers: QuestionAnswer[]) => {
    if (!respondQuestion(question.appSessionId, question.requestId, cancelled, answers)) return;
    dispatch({
      type: 'CLEAR_QUESTION',
      appSessionId: question.appSessionId,
      requestId: question.requestId,
    });
    setShownId((questions.at(at + 1) ?? questions.at(at - 1))?.requestId);
  };

  const count = (asked: SessionQuestion[]) =>
    asked.reduce((sum, { questions: steps }) => sum + steps.length, 0);
  // It leaves without an exit: in the composer, the field takes its place in the
  // same frame.
  return (
    <QuestionCard
      question={question}
      className={className}
      surface={surface}
      others={{
        before: count(questions.slice(0, at)),
        after: count(questions.slice(at + 1)),
        onMove: (by) => {
          const entered = questions[at + by];
          setShownId(entered.requestId);
          return entered;
        },
      }}
      onAnswer={(answers) => {
        settle(false, answers);
      }}
      onCancel={() => {
        settle(true, []);
      }}
    />
  );
}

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

/** The questions other requests hold on either side of the one shown. */
interface OtherQuestions {
  before: number;
  after: number;
  /** Shows the neighbouring request and says which it is. */
  onMove: (by: 1 | -1) => SessionQuestion | undefined;
}

const NO_OTHERS: OtherQuestions = { before: 0, after: 0, onMove: () => undefined };

// The spinner hides Submit's label while the answer sends, so the button names
// itself and reads as unavailable. It keeps focus; next() ignores repeat clicks.
function sendingProps(busy: boolean | undefined) {
  return busy === true ? { 'aria-label': 'Sending answer', 'aria-disabled': true } : {};
}

// One question at a time: its options, then the person's own words. The pager
// walks every open question, whichever request asked it, and Submit sends a
// request once all its questions have an answer. Answers are held per question,
// so moving around never loses one.
export function QuestionCard({
  question,
  className,
  surface = 'card',
  others = NO_OTHERS,
  busy,
  onAnswer,
  onCancel,
}: {
  question: SessionQuestion;
  className?: string;
  surface?: QuestionSurface;
  others?: OtherQuestions;
  /** The answer is on its way: Submit shows it and sends nothing more. */
  busy?: boolean;
  onAnswer: (answers: QuestionAnswer[]) => void;
  /** Offers Dismiss and Escape; a host that cannot cancel the question leaves it out. */
  onCancel?: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const total = question.questions.length;
  const { requestId, whileWorking } = question;
  const [steppers, setSteppers] = useState<Partial<Record<string, StepperState>>>({});
  const stepper = steppers[requestId] ?? createStepper();
  const dispatchStep = (action: StepperAction, id = requestId) => {
    setSteppers((all) => ({
      ...all,
      [id]: stepperReducer(all[id] ?? createStepper(), action),
    }));
  };
  const [folded, setFolded] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  const step = stepper.current;
  const q = question.questions[step];
  const multiSelect = q.multiSelect ?? false;
  const unanswered = question.questions.findIndex(
    (each, index) => index !== step && !canAdvance(stepper, each.index),
  );
  const held = answerFor(stepper, q.index);
  const advanceEnabled = canAdvance(stepper, q.index);
  const inComposer = surface === 'composer';
  const textInset = inComposer ? 'px-3' : 'px-4';
  const optionsInset = inComposer ? 'px-1' : 'px-2';
  const position = others.before + step + 1;
  const count = others.before + total + others.after;

  // The letter keys answer once the card holds focus. It takes focus only from
  // nothing or from its own host (the composer it replaced), never from
  // something else the user is typing in. A question the agent did not stop for
  // never takes it.
  useEffect(() => {
    const card = cardRef.current;
    const focused = document.activeElement;
    if (!card || whileWorking || card.contains(focused)) return;
    if (!focused || focused === document.body || card.parentElement?.contains(focused)) {
      card.focus({ preventScroll: true });
    }
  }, [requestId, whileWorking]);

  const pick = (option: string) => {
    dispatchStep({ type: 'pickOption', questionIndex: q.index, option, multiSelect });
  };

  const next = () => {
    if (!advanceEnabled || busy) return;
    if (unanswered < 0) onAnswer(submissionAnswers(question.questions, stepper));
    else dispatchStep({ type: 'show', step: unanswered });
    // The next question starts on its options, where the letter keys pick.
    cardRef.current?.focus({ preventScroll: true });
  };

  const move = (by: 1 | -1) => {
    const to = step + by;
    if (to >= 0 && to < total) dispatchStep({ type: 'show', step: to });
    else {
      // Coming back enters a request at its last question, going on at its first.
      const entered = others.onMove(by);
      if (entered)
        dispatchStep(
          { type: 'show', step: by < 0 ? entered.questions.length - 1 : 0 },
          entered.requestId,
        );
    }
    // The arrow turns off at either end, and a disabled button would swallow the keys.
    if (position + by === 1 || position + by === count)
      cardRef.current?.focus({ preventScroll: true });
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
      }
      return;
    }
    if (folded || event.metaKey || event.ctrlKey || event.altKey) return;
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
      <div
        className={cn('flex items-center gap-2 py-1.5', inComposer ? 'pl-3 pr-1.5' : 'pl-4 pr-2')}
      >
        <ActivityStatusGlyph status="input" decorative />
        <span className="min-w-0 flex-1 truncate text-label text-secondary">
          {folded
            ? q.question
            : (q.header ?? (whileWorking ? 'Question for you' : 'Waiting for your answer'))}
        </span>
        {count > 1 && (
          <div className="flex shrink-0 items-center">
            <Button
              variant="ghost"
              size="sm"
              icon={ChevronLeft}
              aria-label="Previous question"
              disabled={position === 1}
              onClick={() => {
                move(-1);
              }}
            />
            <span className="text-caption tabular-nums text-muted">
              {position} of {count}
            </span>
            <Button
              variant="ghost"
              size="sm"
              icon={ChevronRight}
              aria-label="Next question"
              disabled={position === count}
              onClick={() => {
                move(1);
              }}
            />
          </div>
        )}
        <div className="flex shrink-0 items-center">
          {whileWorking && (
            <Button
              variant="ghost"
              size="sm"
              icon={folded ? ChevronUp : ChevronDown}
              aria-label="Question"
              aria-expanded={!folded}
              onClick={() => {
                setFolded(!folded);
              }}
            />
          )}
          {onCancel && (
            <Button
              variant="ghost"
              size="sm"
              icon={X}
              aria-label="Dismiss question"
              onClick={onCancel}
            />
          )}
        </div>
      </div>

      <Collapse open={!folded}>
        <div className={cn('text-body-strong text-pretty text-primary break-words', textInset)}>
          {q.question}
        </div>
        {multiSelect && (
          <div className={cn('pt-0.5 text-caption text-muted', textInset)}>
            Choose any that apply
          </div>
        )}

        <div className={cn('flex flex-col gap-0.5 pt-1.5', optionsInset)}>
          {q.options.map((opt, i) => (
            <ChoiceRow
              key={`${opt.label}-${String(i)}`}
              index={i}
              label={opt.label}
              description={opt.description}
              picked={held.selected.includes(opt.label)}
              multiple={multiSelect}
              onClick={() => {
                pick(opt.label);
              }}
            />
          ))}
        </div>

        <div className={cn('flex items-center gap-2 pb-3 pt-1.5', textInset)}>
          <Input
            data-choice-custom
            variant="compact"
            type="text"
            value={held.custom}
            onChange={(e) => {
              dispatchStep({
                type: 'typeAnswer',
                questionIndex: q.index,
                value: e.target.value,
                multiSelect,
              });
            }}
            placeholder={q.options.length > 0 ? 'Or type your own answer' : 'Type your answer'}
            aria-label="Your own answer"
          />
          <Button
            variant="primary"
            onClick={next}
            disabled={!advanceEnabled}
            loading={busy === true}
            {...sendingProps(busy)}
          >
            {unanswered < 0 ? 'Submit' : 'Next'}
          </Button>
        </div>
      </Collapse>
    </motion.div>
  );
}
