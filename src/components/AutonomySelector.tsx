import { Fragment, Suspense, lazy, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { Placement } from '@floating-ui/react';

import type { Autonomy, ProviderKind } from '@droidex/protocol';
import {
  autonomyConsequence,
  AUTONOMY_DESCRIPTIONS,
  AUTONOMY_LABELS,
  AUTONOMY_LEVELS,
} from '../lib/autonomy';
import type { BypassConfirmDialogProps } from './BypassConfirmDialog';
import { Chip } from './ui/Chip';
import { cn } from './ui/cn';
import { Menu } from './ui/Menu';

export type AutonomyScope = 'draft' | 'session' | 'settings';
export type BypassConfirmScope = AutonomyScope | 'automation' | 'bot';

// The phone composer's row has room for a word, not a phrase.
export const SHORT_LABELS: Record<Autonomy, string> = {
  off: 'Ask',
  low: 'Edits',
  medium: 'Auto',
  high: 'Full',
  bypass: 'Bypass',
};

// In the composer the pill already says which chat it belongs to; only the
// settings copy needs to say what its choice applies to.
const CHAT_HEADING = 'When should the agent ask first?';
const HEADINGS: Record<AutonomyScope, string> = {
  draft: CHAT_HEADING,
  session: CHAT_HEADING,
  settings: 'Default for new sessions',
};

// Full access takes the warning colour; Bypass permissions skips safety
// prompts too, so it takes the danger colour.
function levelTone(level: Autonomy): string | undefined {
  if (level === 'bypass') return 'text-danger';
  if (level === 'high') return 'text-warning';
  return undefined;
}

const LazyBypassConfirmDialog = lazy(() => import('./BypassConfirmDialog'));

export function BypassConfirmDialog(props: BypassConfirmDialogProps) {
  return (
    <Suspense fallback={null}>
      <LazyBypassConfirmDialog {...props} />
    </Suspense>
  );
}

// The one autonomy control: a compact pill that opens the five levels with
// their consequences. Controlled — the parent owns the value and the command
// that a selection triggers (draft state, live session update, or the
// persisted default). While `pending`, the parent can show the requested
// level while the provider confirms it.
export default function AutonomySelector({
  scope,
  value,
  provider,
  pending = false,
  disabled = false,
  onSelect,
  placement,
  compact = false,
}: {
  scope: AutonomyScope;
  value: Autonomy;
  /** The chat's harness, so the chosen mode can say what it means there. */
  provider?: ProviderKind;
  pending?: boolean;
  disabled?: boolean;
  onSelect: (level: Autonomy) => void;
  placement?: Placement;
  /** The phone composer's chip: a one-word label, dropped to the glyph alone
   * when its field (an inline-size container) is under 330px, and a touch-sized
   * hit area. */
  compact?: boolean;
}) {
  const inactive = disabled || pending;
  const [open, setOpen] = useState(false);
  const [confirmBypassOpen, setConfirmBypassOpen] = useState(false);
  const [prevInactive, setPrevInactive] = useState(inactive);
  const [prevValue, setPrevValue] = useState(value);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const consequenceId = useId();

  // Clear stale menu/dialog state whenever the control turns inactive or another
  // surface already moved the session into bypass.
  if (inactive !== prevInactive) {
    setPrevInactive(inactive);
    if (inactive) {
      setOpen(false);
      setConfirmBypassOpen(false);
    }
  }
  if (value !== prevValue) {
    setPrevValue(value);
    if (value === 'bypass') setConfirmBypassOpen(false);
  }

  const choose = (level: Autonomy) => {
    setOpen(false);
    if (inactive) return;
    if (level === 'bypass' && value !== 'bypass') {
      setConfirmBypassOpen(true);
      return;
    }
    if (level !== value) onSelect(level);
  };

  const cancelBypass = () => {
    setConfirmBypassOpen(false);
  };

  const confirmBypass = () => {
    setConfirmBypassOpen(false);
    if (!inactive) onSelect('bypass');
  };

  // Each level's number picks it; Menu owns the arrows and type-ahead.
  const pickByNumber = (e: KeyboardEvent<HTMLDivElement>) => {
    if (inactive || e.metaKey || e.ctrlKey || e.altKey || !/^[1-9]$/.test(e.key)) return;
    const level = AUTONOMY_LEVELS.at(Number(e.key) - 1);
    if (!level) return;
    e.preventDefault();
    choose(level);
  };

  const title = pending
    ? 'Updating autonomy…'
    : `${AUTONOMY_LABELS[value]} — ${AUTONOMY_DESCRIPTIONS[value]}`;

  const consequence = autonomyConsequence(provider, value);

  return (
    <>
      <Chip
        ref={buttonRef}
        onClick={() => {
          setOpen((v) => !v);
        }}
        disabled={inactive}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-busy={pending}
        aria-label={`Autonomy: ${AUTONOMY_LABELS[value]}`}
        title={title}
        className={compact ? 'touch-target shrink-0' : undefined}
      >
        {compact ? (
          <span
            className={cn(
              'truncate [@container(max-width:329px)]:hidden',
              !inactive && levelTone(value),
            )}
          >
            {SHORT_LABELS[value]}
          </span>
        ) : (
          <span className={cn('truncate', !inactive && levelTone(value))}>
            {AUTONOMY_LABELS[value]}
          </span>
        )}
      </Chip>

      <Menu
        open={open && !inactive}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={buttonRef}
        label="Autonomy"
        placement={placement}
        width={400}
        onKeyDown={pickByNumber}
      >
        <Menu.Label>{HEADINGS[scope]}</Menu.Label>
        {AUTONOMY_LEVELS.map((level) => (
          <Fragment key={level}>
            {level === 'bypass' && <Menu.Divider />}
            <Menu.Item
              danger={level === 'bypass'}
              checked={level === value}
              aria-describedby={level === value && consequence ? consequenceId : undefined}
              onSelect={() => {
                choose(level);
              }}
            >
              <span className="min-w-0 flex-1">
                <span className={cn('block', level === 'high' && 'text-warning')}>
                  {AUTONOMY_LABELS[level]}
                </span>
                <Menu.Description>{AUTONOMY_DESCRIPTIONS[level]}</Menu.Description>
              </span>
            </Menu.Item>
          </Fragment>
        ))}
        {/* What the chosen level means on this chat's harness. */}
        {consequence && <Menu.Note id={consequenceId}>{consequence}</Menu.Note>}
      </Menu>

      {confirmBypassOpen && !inactive && (
        <BypassConfirmDialog scope={scope} onCancel={cancelBypass} onConfirm={confirmBypass} />
      )}
    </>
  );
}
