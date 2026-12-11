import { Suspense, lazy, startTransition, useRef, useState } from 'react';
import type { Placement } from '@floating-ui/react';
import { Brain } from '@droidex/icons';
import { offersReasoningEffort, reasoningEffortLabel } from '../../lib/reasoningEffort';
import type { ModelInfo, ProviderKind, ReasoningEffort } from '@droidex/protocol';
import { Chip } from '../ui/Chip';
import { Popover } from '../ui/Popover';

const loadReasoningPanel = () => import('./ReasoningPanel');
const ReasoningPanel = lazy(loadReasoningPanel);

function offersEffortChoice(model: ModelInfo | undefined): boolean {
  return offersReasoningEffort(model) && (model?.supportedReasoningEfforts?.length ?? 0) > 1;
}

interface ReasoningChipProps {
  appSessionId: string | null;
  model: ModelInfo | undefined;
  /** The effort the chat shows, already resolved against its model. */
  effort: ReasoningEffort | undefined;
  provider: ProviderKind;
  placement: Placement;
}

/**
 * The composer's reasoning control beside the model chip: it names the level the
 * chat runs at and opens the effort slider for its model. It exists only when
 * that model publishes more than one effort to pick between.
 */
export function ReasoningChip(props: ReasoningChipProps) {
  if (!offersEffortChoice(props.model)) return null;
  return <ReasoningChipControl key={props.model?.id} {...props} />;
}

function ReasoningChipControl({
  appSessionId,
  model,
  effort,
  provider,
  placement,
}: ReasoningChipProps) {
  const [open, setOpen] = useState(false);
  const chipRef = useRef<HTMLButtonElement>(null);
  // A chat with no effort of its own runs at its model's default.
  const level = effort ?? model?.defaultReasoningEffort;
  const levelLabel = level ? reasoningEffortLabel(level, provider) : undefined;
  const label = levelLabel ? `Reasoning: ${levelLabel}` : 'Reasoning';

  return (
    <>
      <Chip
        ref={chipRef}
        icon={Brain}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onPointerEnter={() => {
          void loadReasoningPanel();
        }}
        onClick={() => {
          // A transition lets the code-split panel render before the layer
          // shows, instead of Suspense holding its content back for 300ms.
          startTransition(() => {
            setOpen((value) => !value);
          });
        }}
      >
        {levelLabel && (
          <span className={`capitalize ${level === 'ultra' ? 'text-ultra' : ''}`}>
            {levelLabel}
          </span>
        )}
      </Chip>
      <Suspense fallback={null}>
        <Popover
          open={open}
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
