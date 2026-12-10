import { useEffect, useId, useMemo, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ChevronDown, Circle } from 'lucide-react';
import { Spinner } from '@droidex/icons';
import { shallowEqual, useStoreSelector, type AppState } from '../../hooks/useStore';
import { useSessionLive } from '../../hooks/useSessionLive';
import {
  activeTodoIndex,
  hasTodoPayload,
  isTodoTool,
  latestTodoSnapshot,
  type TodoItem,
  type TodoStatus,
} from '../../lib/tools';
import { createIncrementalTranscriptFilter } from '../../lib/incrementalTranscriptFilter';
import { visibleSessionTarget } from '../../lib/childSessions';
import type { TranscriptEvent } from '@droidex/protocol';

const EASE = [0.16, 1, 0.3, 1] as const;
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

function stepTone(item: TodoItem, isActive: boolean): string {
  if (isActive) return 'text-primary font-medium';
  if (item.status === 'completed') return 'text-secondary';
  return 'text-muted';
}

// Completed steps stay filled; pending and stopped steps keep an empty ring.
function StepRing({
  status,
  active,
  spinning,
}: {
  status: TodoStatus;
  active: boolean;
  spinning: boolean;
}) {
  if (status === 'completed') {
    return (
      <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-accent">
        <Check className="h-2 w-2 text-bg" strokeWidth={3} />
      </span>
    );
  }
  if (active && spinning) {
    return <Spinner className="size-icon-sm shrink-0 text-primary motion-safe:animate-spin-slow" />;
  }
  return <Circle className="size-icon-sm shrink-0 text-muted/30" strokeWidth={2.5} />;
}

// The model's plan for the composer's session, tucked behind the composer.
// Mission control owns its own feature progress, so this stays out of those
// sessions.
export default function PlanSteps({
  appSessionId,
  expanded,
  onExpandedChange,
}: {
  appSessionId: string | null;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}) {
  const { isMissionControl, selectedAgent } = useStoreSelector((state) => {
    const session = appSessionId ? state.sessions[appSessionId] : null;
    const visibleTarget = visibleSessionTarget(
      appSessionId ?? undefined,
      state.selectedChild,
      state.childSessions,
      state.childAccess,
    );
    return {
      isMissionControl: session?.sessionPurpose === 'mission-control',
      selectedAgent: visibleTarget.kind === 'child' ? visibleTarget.childSessionId : null,
    };
  }, shallowEqual);
  const isLive = useSessionLive(appSessionId);

  const selectSteps = useMemo(
    () => createPlanStepsSelector(isMissionControl ? null : appSessionId, selectedAgent),
    [appSessionId, isMissionControl, selectedAgent],
  );
  const steps = useStoreSelector(selectSteps);

  const resetKey = `${appSessionId ?? ''}:${selectedAgent ?? ''}`;
  return (
    <PlanStepsPanel
      key={resetKey}
      steps={steps}
      isRunning={isLive}
      resetKey={resetKey}
      expanded={expanded}
      onExpandedChange={onExpandedChange}
    />
  );
}

// One line for the step the plan is on, expandable into the whole list.
export function PlanStepsPanel({
  steps,
  isRunning,
  resetKey,
  expanded,
  onExpandedChange,
}: {
  steps: TodoItem[];
  isRunning: boolean;
  resetKey: string;
  // The composer dock owns the disclosure: only one docked line is ever open.
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  useEffect(() => {
    onExpandedChange(false);
  }, [resetKey, onExpandedChange]);
  useEffect(() => {
    if (!expanded) return;
    const collapseOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !panelRef.current?.contains(event.target)) {
        onExpandedChange(false);
      }
    };
    document.addEventListener('pointerdown', collapseOutside);
    return () => {
      document.removeEventListener('pointerdown', collapseOutside);
    };
  }, [expanded, onExpandedChange]);

  const activeIndex = activeTodoIndex(steps);
  const current = activeIndex >= 0 ? steps[activeIndex] : undefined;
  const allDone = steps.length > 0 && steps.every((s) => s.status === 'completed');

  return (
    <AnimatePresence initial={false}>
      {current && (
        <motion.div
          ref={panelRef}
          key="plan-steps"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 10 }}
          transition={{ duration: 0.22, ease: EASE }}
          className="relative z-0 mx-10 -mb-3 min-w-0 overflow-hidden rounded-t-xl bg-surface pb-4 shadow-sm"
        >
          <button
            type="button"
            onClick={() => {
              onExpandedChange(!expanded);
            }}
            aria-expanded={expanded}
            aria-controls={listId}
            className="flex w-full min-w-0 items-center gap-2.5 px-4 py-2.5 text-left transition-colors hover:bg-elevated"
          >
            <StepRing
              status={allDone ? 'completed' : current.status}
              active={!allDone}
              spinning={isRunning}
            />
            <span className="min-w-0 flex-1 truncate text-body text-primary">{current.text}</span>
            <ChevronDown
              className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform duration-200 ${expanded ? 'rotate-180' : ''}`}
            />
          </button>

          <motion.div
            id={listId}
            initial={false}
            animate={{ height: expanded ? 'auto' : 0 }}
            transition={{ duration: 0.24, ease: EASE }}
            className="expanded-steps scrollbar-gutter-auto min-h-0 overflow-y-auto"
            style={{ maxHeight: 'min(40vh, 350px)' }}
          >
            {steps.map((step, i) =>
              i === activeIndex ? null : (
                <div
                  key={`${String(i)}-${step.text}`}
                  className="flex min-w-0 items-center gap-2.5 px-4 py-1.5"
                >
                  <StepRing status={step.status} active={false} spinning={false} />
                  <span className={`min-w-0 flex-1 truncate text-body ${stepTone(step, false)}`}>
                    {step.text}
                  </span>
                </div>
              ),
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
