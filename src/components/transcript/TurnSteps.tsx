import { CircleCheckFilled, CircleDashed } from '@droidex/icons';
import { Spinner } from '../ui/Spinner';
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
    // A Project can show its new lead's chat a moment before the chat itself arrives.
    const sessions: Partial<AppState['sessions']> = state.sessions;
    const visible = visibleSessionTarget(
      appSessionId,
      state.selectedChild,
      state.childSessions,
      state.childAccess,
    );
    return {
      // Mission control owns its own feature progress.
      missionControl: sessions[appSessionId]?.sessionPurpose === 'mission-control',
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
          <span
            className="flex shrink-0 items-center"
            style={{ height: 'var(--line-height-body)' }}
          >
            <StepMark done={step.status === 'completed'} active={index === activeIndex} />
          </span>
          <span className={`min-w-0 flex-1 text-body ${stepTone(step, index === activeIndex)}`}>
            <span className="sr-only">{STEP_STATUS[step.status]}</span>
            {step.text}
          </span>
        </li>
      ))}
    </ol>
  );
}

// The marks only show the state, so screen readers hear it in words.
const STEP_STATUS: Record<TodoItem['status'], string> = {
  completed: 'Done: ',
  in_progress: 'In progress: ',
  pending: 'To do: ',
};

function stepTone(step: TodoItem, active: boolean): string {
  if (active) return 'text-primary';
  return step.status === 'completed' ? 'text-secondary' : 'text-muted';
}

function StepMark({ done, active }: { done: boolean; active: boolean }) {
  if (active)
    return <Spinner className="size-icon-sm text-primary motion-safe:animate-spin-slow" />;
  const Icon = done ? CircleCheckFilled : CircleDashed;
  return <Icon className="size-icon-sm text-muted opacity-70" />;
}
