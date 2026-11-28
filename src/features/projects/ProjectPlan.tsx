import type { ProjectStep } from '@droidex/protocol';
import { finishedSteps } from './threadBoard';

/** One segment per step, so the lead's progress reads at a glance. */
export function PlanMeter({ plan }: { plan: readonly ProjectStep[] }) {
  return (
    <div
      role="img"
      aria-label={`${String(finishedSteps(plan))} of ${String(plan.length)} steps done`}
      className="mt-3 flex gap-0.5"
    >
      {plan.map((step) => (
        <span
          key={step.id}
          className={`h-1 flex-1 rounded-full ${STEP_TONE[step.state ?? 'planned']}`}
        />
      ))}
    </div>
  );
}

const STEP_TONE: Record<NonNullable<ProjectStep['state']>, string> = {
  planned: 'bg-active',
  doing: 'bg-muted/50',
  review: 'bg-muted/50',
  done: 'bg-success',
  blocked: 'bg-warning',
};
