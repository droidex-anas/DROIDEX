import { useId, useRef, type KeyboardEvent } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { type ProviderKind, type ProviderStatus } from '@droidex/protocol';
import { ModelIcon } from '../../components/ModelIcon';
import { cn } from '../../components/ui/cn';
import { Tooltip } from '../../components/ui/Tooltip';
import { harnessChoice, PROVIDER_MARKS, runnableProviders } from './providerIdentity';
import { useEnabledAgents } from './useEnabledAgents';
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

function segmentTone(selected: boolean): string {
  return selected
    ? 'text-primary'
    : 'cursor-pointer text-muted hover:bg-raised/60 hover:text-primary';
}

function nextIndex(current: number, step: 1 | -1, count: number): number {
  return (((current + step) % count) + count) % count;
}

/**
 * Harness picker for the chat and side-chat model popovers: balanced multi-row
 * segments with a sliding selection pill and keyboard roving focus. Only
 * runnable harnesses appear; setup belongs in onboarding and settings.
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
  const enabledAgents = useEnabledAgents();
  const choices = runnableProviders(statuses, enabledAgents).map((kind) => ({
    kind,
    ...harnessChoice(kind, provider),
  }));
  const count = choices.length;
  const selectedIndex = choices.findIndex((choice) => choice.selected);
  // Keep the group keyboard-reachable even if the current harness is unavailable.
  const focusIndex = selectedIndex >= 0 ? selectedIndex : 0;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    let target = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      target = nextIndex(focusIndex, 1, count);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      target = nextIndex(focusIndex, -1, count);
    } else if (event.key === 'Home') {
      target = 0;
    } else if (event.key === 'End') {
      target = count - 1;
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

  if (count === 0) return null;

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
      {choices.map(({ kind, selected, title }, index) => (
        <Tooltip key={kind} label={title} className={cn('min-w-0', segmentSpanClass(index, count))}>
          <button
            ref={(node) => {
              buttonsRef.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={index === focusIndex ? 0 : -1}
            // Keep typing focus in the popover's search field on pointer clicks;
            // Tab and arrow keys still focus and move through the radio group.
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onClick={() => {
              onSelect(kind);
            }}
            className={cn(
              'group relative flex h-control-sm w-full min-w-0 select-none items-center justify-center rounded-sm px-1 text-label transition-colors',
              segmentTone(selected),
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
                  !selected && 'opacity-70 group-hover:opacity-100',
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
