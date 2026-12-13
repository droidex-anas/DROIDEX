import { memo, useMemo } from 'react';
import { Check, Circle, Spinner } from '@droidex/icons';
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

export function createPlanStepsSelector(
  appSessionId: string | null,
  childSessionId: string | null,
): (state: Pick<AppState, 'transcripts' | 'transcriptMutations'>) => TodoItem[] {
  const filterTranscript = createIncrementalTranscriptFilter();
  let previousTranscript = EMPTY_TRANSCRIPT;
  let previousTodoEvents = EMPTY_TRANSCRIPT;
  let previousSteps: TodoItem[] = [];
  const includes = (event: TranscriptEvent): boolean => {
    const matchesSource = childSessionId
      ? event.sourceSessionId === childSessionId
      : event.role === 'primary';
    return (
      matchesSource &&
      event.kind === 'tool_call' &&
      isTodoTool(event.toolName) &&
      hasTodoPayload(event.toolArgs)
    );
  };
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
  if (!live || steps.every((step) => step.status === 'completed')) return null;
  return (
    <section
      data-testid="turn-steps"
      className="cue-enter mx-auto min-w-0 max-w-transcript rounded-xl bg-surface px-1.5 py-3"
    >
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

// A finished step is filled, the one in hand turns, and the rest wait as an
// empty ring.
function StepMark({ done, active }: { done: boolean; active: boolean }) {
  if (done) {
    return (
      <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-accent">
        <Check className="h-2 w-2 text-bg" strokeWidth={3} />
      </span>
    );
  }
  if (active) {
    return <Spinner className="step-spin size-icon-sm text-primary" />;
  }
  return <Circle className="size-icon-sm text-muted/30" strokeWidth={2.5} />;
}
