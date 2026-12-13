import { memo, useMemo } from 'react';
import type { TranscriptEvent } from '@droidex/protocol';
import { shallowEqual, useStoreSelector, type AppState } from '../../hooks/useStore';
import { useSessionLive } from '../../hooks/useSessionLive';
import { visibleSessionTarget } from '../../lib/childSessions';
import { createIncrementalTranscriptFilter } from '../../lib/incrementalTranscriptFilter';
import {
  activeTodoIndex,
  hasTodoPayload,
  isTodoTool,
  latestTodoSnapshot,
  type TodoItem,
} from '../../lib/tools';

/* The running turn's plan, as one card at the transcript's tail. It sits under
   the turn's latest note and above the live cue, so following the turn keeps
   it in view; it leaves when the plan is done. */

const EMPTY_TRANSCRIPT: TranscriptEvent[] = [];

function sameTodoItems(left: readonly TodoItem[], right: readonly TodoItem[]): boolean {
  return (
    left.length === right.length &&
    left.every(
      (item, index) => item.text === right[index]?.text && item.status === right[index]?.status,
    )
  );
}

// A complete plan from the agent whose steps are shown: the primary, or the
// selected child.
function isPlanUpdate(event: TranscriptEvent, childSessionId: string | null): boolean {
  const matchesSource = childSessionId
    ? event.sourceSessionId === childSessionId
    : event.role === 'primary';
  return (
    matchesSource &&
    event.kind === 'tool_call' &&
    isTodoTool(event.toolName) &&
    hasTodoPayload(event.toolArgs)
  );
}

export function createPlanStepsSelector(
  appSessionId: string | null,
  childSessionId: string | null,
): (state: Pick<AppState, 'transcripts' | 'transcriptMutations'>) => TodoItem[] {
  const filterTranscript = createIncrementalTranscriptFilter();
  let previousTranscript = EMPTY_TRANSCRIPT;
  let previousTodoEvents = EMPTY_TRANSCRIPT;
  let previousSteps: TodoItem[] = [];
  const includes = (event: TranscriptEvent) => isPlanUpdate(event, childSessionId);
  return (state) => {
    const transcript = appSessionId
      ? (state.transcripts[appSessionId] ?? EMPTY_TRANSCRIPT)
      : EMPTY_TRANSCRIPT;
    if (transcript === previousTranscript) return previousSteps;
    previousTranscript = transcript;
    const mutation = appSessionId ? state.transcriptMutations[appSessionId] : undefined;
    const todoEvents = filterTranscript({
      conversationKey: appSessionId ?? '',
      source: transcript,
      mutation,
      includes,
    });
    if (todoEvents === previousTodoEvents) return previousSteps;
    previousTodoEvents = todoEvents;
    const nextSteps = latestTodoSnapshot(todoEvents).todos;
    if (!sameTodoItems(previousSteps, nextSteps)) previousSteps = nextSteps;
    return previousSteps;
  };
}

// True when the person has written into the turn since the plan last changed:
// the steps shown may no longer be what the agent will do next. Read from the
// tail, so it stops at whichever of the two came last.
function planPredatesSteer(
  transcript: readonly TranscriptEvent[],
  childSessionId: string | null,
): boolean {
  for (let index = transcript.length - 1; index >= 0; index -= 1) {
    const event = transcript[index];
    if (event.author === 'user') return event.steered === true;
    if (isPlanUpdate(event, childSessionId)) return false;
  }
  return false;
}

export default memo(function TurnSteps({
  appSessionId,
  plan = true,
}: {
  appSessionId: string;
  // Design reads the plan from its status line instead.
  plan?: boolean;
}) {
  const { missionControl, selectedAgent } = useStoreSelector((state) => {
    const visible = visibleSessionTarget(
      appSessionId,
      state.selectedChild,
      state.childSessions,
      state.childAccess,
    );
    return {
      // Mission control owns its own feature progress.
      missionControl: state.sessions[appSessionId].sessionPurpose === 'mission-control',
      selectedAgent: visible.kind === 'child' ? visible.childSessionId : null,
    };
  }, shallowEqual);
  const live = useSessionLive(appSessionId);
  const showPlan = plan && !missionControl;
  const selectSteps = useMemo(
    () => createPlanStepsSelector(showPlan ? appSessionId : null, selectedAgent),
    [appSessionId, showPlan, selectedAgent],
  );
  const steps = useStoreSelector(selectSteps);
  const stale = useStoreSelector((state) =>
    planPredatesSteer(state.transcripts[appSessionId] ?? EMPTY_TRANSCRIPT, selectedAgent),
  );
  if (!live || steps.every((step) => step.status === 'completed')) return null;
  return (
    <section
      data-testid="turn-steps"
      className="cue-enter mx-auto min-w-0 max-w-transcript rounded-xl bg-surface px-1.5 py-3"
    >
      {stale && (
        <p className="px-4 pb-1.5 text-label text-muted">Plan from before your last message</p>
      )}
      <PlanList steps={steps} />
    </section>
  );
});

function PlanList({ steps }: { steps: readonly TodoItem[] }) {
  const activeIndex = activeTodoIndex(steps);
  return (
    <ol>
      {steps.map((step, index) => (
        <li
          key={`${String(index)}-${step.text}`}
          className="flex min-w-0 items-start gap-3 px-4 py-1.5"
        >
          <span className="flex h-5 shrink-0 items-center">
            <StepMark done={step.status === 'completed'} active={index === activeIndex} />
          </span>
          <span className={`min-w-0 flex-1 text-body ${stepTone(step, index === activeIndex)}`}>
            {step.text}
          </span>
        </li>
      ))}
    </ol>
  );
}

function stepTone(step: TodoItem, active: boolean): string {
  if (active) return 'text-primary';
  return step.status === 'completed' ? 'text-secondary' : 'text-muted';
}

// Every mark is one 16px disc, so the column reads as a quiet rail: done is a
// soft filled disc with the tick cut out of it, the step in hand turns an arc
// over a faint ring, and
// what is still to come waits as a dashed ring.
function StepMark({ done, active }: { done: boolean; active: boolean }) {
  if (active) {
    return (
      <svg viewBox="0 0 16 16" className="size-icon-sm text-primary" aria-hidden>
        <circle
          cx="8"
          cy="8"
          r="6.25"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          opacity="0.2"
        />
        <path
          className="step-spin"
          d="M8 1.75a6.25 6.25 0 0 1 3.125 11.663"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" className="size-icon-sm text-muted" aria-hidden>
      {done ? (
        <>
          <circle cx="8" cy="8" r="7" fill="currentColor" opacity="0.7" />
          <path
            d="M5 8.2l2 2 4-4.2"
            fill="none"
            stroke="var(--bg)"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : (
        <circle
          cx="8"
          cy="8"
          r="6.25"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeDasharray="2.2 2.2"
          opacity="0.7"
        />
      )}
    </svg>
  );
}
