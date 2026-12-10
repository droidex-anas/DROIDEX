import { useId, useRef, type KeyboardEvent } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { PROVIDER_KINDS, type ProviderKind, type ProviderStatus } from '@droidex/protocol';
import { ModelIcon } from '../../components/ModelIcon';
import { cn } from '../../components/ui/cn';
import { Tooltip } from '../../components/ui/Tooltip';
import { harnessChoice, PROVIDER_MARKS } from './providerIdentity';
import { SPRING } from '../../lib/motion';

// The rail speaks in full harness names; the segmented tray has room for short ones.
const SHORT_LABELS: Record<ProviderKind, string> = {
  droid: 'Droid',
  claude: 'Claude',
  codex: 'Codex',
  devin: 'Devin',
  opencode: 'OpenCode',
  grok: 'Grok',
  gemini: 'Gemini',
  cursor: 'Cursor',
  pi: 'Pi',
  amp: 'Amp',
  antigravity: 'Antigravity',
  copilot: 'Copilot',
};

function gridColumnsClass(count: number): string {
  if (count <= 1) return 'grid-cols-1';
  if (count === 2 || count === 4) return 'grid-cols-2';
  if (count % 3 === 0) return 'grid-cols-3';
  return 'grid-cols-6';
}

// Rows of three stay balanced until a remainder of 1 or 2 would leave an empty
// corner; pairing the final 2 or 4 harnesses in halves fills the track evenly.
function segmentSpanClass(index: number, count: number): string {
  if (count <= 4 || count % 3 === 0) return '';
  const halfRowItems = count % 3 === 1 ? 4 : 2;
  return index >= count - halfRowItems ? 'col-span-3' : 'col-span-2';
}

function segmentTone(selected: boolean, unavailable: boolean): string {
  if (selected) return 'text-primary';
  if (unavailable) return 'text-muted';
  return 'cursor-pointer text-muted hover:bg-raised/60 hover:text-primary';
}

function nextEnabledIndex(current: number, step: 1 | -1, disabled: readonly boolean[]): number {
  const count = disabled.length;
  for (let offset = 1; offset < count; offset++) {
    const next = (((current + step * offset) % count) + count) % count;
    if (!disabled[next]) return next;
  }
  return -1;
}

/**
 * Harness picker for the chat and side-chat model popovers: balanced multi-row
 * segments with a sliding selection pill and keyboard roving focus. As on the
 * rail, a harness with no usable status is not pickable yet.
 */
export default function HarnessSegments({
  provider,
  statuses,
  onSelect,
}: {
  provider: ProviderKind;
  statuses: ProviderStatus[];
  onSelect: (kind: ProviderKind) => void;
}) {
  const groupId = useId();
  const reduceMotion = useReducedMotion();
  const buttonsRef = useRef<(HTMLButtonElement | null)[]>([]);
  const count = PROVIDER_KINDS.length;

  const choices = PROVIDER_KINDS.map((kind) => ({
    kind,
    ...harnessChoice(kind, provider, statuses),
  }));
  const disabledFlags = choices.map((choice) => choice.disabled);
  const selectedIndex = choices.findIndex((choice) => choice.selected && !choice.disabled);
  // Keep the group keyboard-reachable even if the current harness is unavailable.
  const focusIndex =
    selectedIndex >= 0 ? selectedIndex : choices.findIndex((choice) => !choice.disabled);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    let target = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      target = nextEnabledIndex(focusIndex, 1, disabledFlags);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      target = nextEnabledIndex(focusIndex, -1, disabledFlags);
    } else if (event.key === 'Home') {
      target = disabledFlags.findIndex((disabled) => !disabled);
    } else if (event.key === 'End') {
      for (let i = count - 1; i >= 0; i--) {
        if (!disabledFlags[i]) {
          target = i;
          break;
        }
      }
    } else {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    event.nativeEvent.stopPropagation();
    if (target < 0) return;
    const choice = choices[target];
    if (!choice.selected) onSelect(choice.kind);
    buttonsRef.current[target]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label="Harness"
      onKeyDown={handleKeyDown}
      className={cn(
        'grid shrink-0 gap-1 rounded-md bg-elevated p-1 dark:bg-bg/60',
        gridColumnsClass(count),
      )}
    >
      {choices.map(({ kind, selected, disabled: unavailable, title }, index) => (
        <Tooltip key={kind} label={title} className={cn('min-w-0', segmentSpanClass(index, count))}>
          <button
            ref={(node) => {
              buttonsRef.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={index === focusIndex ? 0 : -1}
            disabled={unavailable}
            // Keep typing focus in the popover's search field on pointer clicks;
            // Tab and arrow keys still focus and move through the radio group.
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onClick={() => {
              if (!selected) onSelect(kind);
            }}
            className={cn(
              'group relative flex h-control-sm w-full min-w-0 select-none items-center justify-center rounded-sm px-1 text-label transition-colors disabled:cursor-not-allowed disabled:opacity-40',
              segmentTone(selected, unavailable),
            )}
          >
            {selected && (
              <motion.span
                layoutId={`harness-pill-${groupId}`}
                aria-hidden
                className="absolute inset-0 rounded-sm bg-raised shadow-sm"
                transition={reduceMotion ? { duration: 0 } : SPRING.press}
              />
            )}
            <span className="relative flex min-w-0 items-center gap-1.5">
              <span
                className={cn(
                  'flex shrink-0 items-center transition-opacity',
                  !selected && !unavailable && 'opacity-70 group-hover:opacity-100',
                )}
              >
                <ModelIcon provider={PROVIDER_MARKS[kind]} size={14} />
              </span>
              <span className="truncate">{SHORT_LABELS[kind]}</span>
            </span>
          </button>
        </Tooltip>
      ))}
    </div>
  );
}
