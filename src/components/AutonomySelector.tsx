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
import type { SelectField } from './ui/Select';

export type AutonomyScope = 'draft' | 'session' | 'settings' | 'teammate';
export type BypassConfirmScope = AutonomyScope | 'automation' | 'bot';

// The phone composer's row has room for a word, not a phrase.
export const SHORT_LABELS: Record<Autonomy, string> = {
  off: 'Ask',
  low: 'Edits',
  medium: 'Auto',
  high: 'Full',
  bypass: 'Bypass',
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
  onSelect,
  placement,
  compact = false,
  field: Field,
}: {
  scope: AutonomyScope;
  value: Autonomy;
  /** The chat's harness, so the chosen mode can say what it means there. */
  provider?: ProviderKind;
  pending?: boolean;
  onSelect: (level: Autonomy) => void;
  placement?: Placement;
  /** The phone composer's chip: a one-word label, dropped to the glyph alone
   * when its field (an inline-size container) is under 330px, and a touch-sized
   * hit area. */
  compact?: boolean;
  /** In a form it opens from the field its neighbours have. */
  field?: typeof SelectField;
}) {
  const [open, setOpen] = useState(false);
  const [confirmBypassOpen, setConfirmBypassOpen] = useState(false);
  const [prevPending, setPrevPending] = useState(pending);
  const [prevValue, setPrevValue] = useState(value);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const consequenceId = useId();

  // Clear stale menu/dialog state whenever a change is pending or another
  // surface already moved the session into bypass.
  if (pending !== prevPending) {
    setPrevPending(pending);
    if (pending) {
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
    if (pending) return;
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
    if (!pending) onSelect('bypass');
  };

  // Each level's number picks it; Menu owns the arrows and type-ahead.
  const pickByNumber = (e: KeyboardEvent<HTMLDivElement>) => {
    if (pending || e.metaKey || e.ctrlKey || e.altKey || !/^[1-9]$/.test(e.key)) return;
    const level = AUTONOMY_LEVELS.at(Number(e.key) - 1);
    if (!level) return;
    e.preventDefault();
    choose(level);
  };

  const title = pending
    ? 'Updating autonomy…'
    : `${AUTONOMY_LABELS[value]} — ${AUTONOMY_DESCRIPTIONS[value]}`;

  const consequence = autonomyConsequence(provider, value);
  const toggle = () => {
    setOpen((v) => !v);
  };

  return (
    <>
      {Field ? (
        <Field
          ref={buttonRef}
          label="Access"
          text={AUTONOMY_LABELS[value]}
          open={open}
          haspopup="menu"
          onClick={toggle}
        />
      ) : (
        <Chip
          ref={buttonRef}
          onClick={toggle}
          disabled={pending}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-busy={pending}
          aria-label={`Autonomy: ${AUTONOMY_LABELS[value]}`}
          title={title}
          className={compact ? 'touch-target shrink-0' : undefined}
        >
          <span
            className={cn(
              'truncate',
              compact && '[@container(max-width:329px)]:hidden',
              !pending && levelTone(value),
            )}
          >
            {(compact ? SHORT_LABELS : AUTONOMY_LABELS)[value]}
          </span>
        </Chip>
      )}

      <Menu
        open={open && !pending}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={buttonRef}
        label="Autonomy"
        placement={placement}
        width={400}
        onKeyDown={pickByNumber}
      >
        {/* In the composer the pill already says which chat it belongs to; only the
            settings copy needs to say what its choice applies to. */}
        <Menu.Label>
          {scope === 'settings' ? 'Default for new sessions' : 'When should the agent ask first?'}
        </Menu.Label>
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

      {confirmBypassOpen && !pending && (
        <BypassConfirmDialog scope={scope} onCancel={cancelBypass} onConfirm={confirmBypass} />
      )}
    </>
  );
}
