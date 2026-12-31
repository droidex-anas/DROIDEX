import { Suspense, lazy, startTransition, useRef, useState } from 'react';
import type { Placement } from '@floating-ui/react';
import { Brain } from '@droidex/icons';
import { hasUltraColor, offersReasoningEffort } from '../../lib/reasoningEffort';
import type { ModelInfo, ReasoningEffort } from '@droidex/protocol';
import { Chip } from '../ui/Chip';
import { Popover } from '../ui/Popover';

const loadReasoningPanel = () => import('./ReasoningPanel');
const ReasoningPanel = lazy(loadReasoningPanel);

function offersEffortChoice(model: ModelInfo | undefined): boolean {
  return offersReasoningEffort(model) && (model?.supportedReasoningEfforts?.length ?? 0) > 1;
}

/**
 * The composer's reasoning control beside the model chip: it names the level the
 * chat runs at and opens the effort slider for its model. A model with no
 * levels to pick between keeps it in place, dimmed, so the row does not shift
 * between models.
 */
export function ReasoningChip({
  appSessionId,
  model,
  effort,
  ultracode,
  placement,
  compact = false,
}: {
  appSessionId: string | null;
  model: ModelInfo | undefined;
  /** The effort the chat shows, already resolved against its model. */
  effort: ReasoningEffort | undefined;
  /** Whether the chat runs Ultracode on top of that effort. */
  ultracode: boolean;
  placement: Placement;
  /** The phone composer's chip: only when there is a level to pick, named by
   * the level alone, with a touch-sized hit area. */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const chipRef = useRef<HTMLButtonElement>(null);
  const canPick = offersEffortChoice(model);
  // A chat with no effort of its own runs at its model's default, which some
  // harnesses keep to themselves.
  const shown = effort ?? model?.defaultReasoningEffort;
  const level = canPick ? (shown ?? 'default') : undefined;
  const levelLabel = level ? `Reasoning: ${level}` : 'Reasoning';
  const noChoice = model
    ? 'This model has no reasoning levels to choose'
    : 'Reasoning levels appear once this model is listed';
  const label = ultracode ? `${levelLabel}, Ultracode on` : levelLabel;
  if (compact && !canPick) return null;

  return (
    <>
      <Chip
        ref={chipRef}
        icon={compact ? undefined : Brain}
        className={compact ? 'touch-target min-w-0' : 'shrink-0'}
        aria-disabled={!canPick || undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        title={canPick ? label : noChoice}
        onPointerEnter={() => {
          if (canPick) void loadReasoningPanel();
        }}
        onClick={() => {
          if (!canPick) return;
          // A transition lets the code-split panel render before the layer
          // shows, instead of Suspense holding its content back for 300ms.
          startTransition(() => {
            setOpen((value) => !value);
          });
        }}
      >
        {level && (
          <span
            className={`composer-level capitalize ${compact ? 'truncate' : ''} ${hasUltraColor(shown) ? 'text-ultra' : ''}`}
          >
            {level}
          </span>
        )}
        {ultracode && <span className="composer-ultracode text-ultra">Ultracode</span>}
      </Chip>
      <Suspense fallback={null}>
        <Popover
          open={open && canPick}
          onClose={() => {
            setOpen(false);
          }}
          anchorRef={chipRef}
          label="Reasoning"
          placement={placement}
        >
          <ReasoningPanel appSessionId={appSessionId} />
        </Popover>
      </Suspense>
    </>
  );
}
