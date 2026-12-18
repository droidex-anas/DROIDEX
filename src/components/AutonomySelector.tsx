import { useId, useRef, useState, type KeyboardEvent } from 'react';
import type { Placement } from '@floating-ui/react';

import type { Autonomy, ProviderKind } from '@droidex/protocol';
import {
  autonomyConsequence,
  AUTONOMY_DESCRIPTIONS,
  AUTONOMY_LABELS,
  AUTONOMY_LEVELS,
} from '../lib/autonomy';
import { useViewportLayout } from '../hooks/useViewportLayout';
import { Chip } from './ui/Chip';
import { cn } from './ui/cn';
import { Menu } from './ui/Menu';

export type AutonomyScope = 'draft' | 'session' | 'settings';

// The phone composer's row has room for a word, not a phrase.
export const SHORT_LABELS: Record<Autonomy, string> = {
  off: 'Ask',
  low: 'Edits',
  medium: 'Auto',
  high: 'Full',
};

// In the composer the pill already says which chat it belongs to; only the
// settings copy needs to say what its choice applies to.
const HEADINGS: Record<AutonomyScope, string> = {
  draft: 'When should the agent ask first?',
  session: 'When should the agent ask first?',
  settings: 'Default for new sessions',
};

// Full access is the one level that stops asking, so it alone takes a colour.
function levelTone(level: Autonomy): string | undefined {
  return level === 'high' ? 'text-warning' : undefined;
}

// The one autonomy control: a compact pill that opens the four levels with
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
  const [open, setOpen] = useState(false);
  const { touch } = useViewportLayout();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const consequenceId = useId();

  const choose = (level: Autonomy) => {
    // Reselecting the confirmed level can revoke a different pending grant.
    if (pending || level !== value) onSelect(level);
    setOpen(false);
  };

  // Each level's number picks it; Menu owns the arrows and type-ahead.
  const pickByNumber = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!/^[1-9]$/.test(e.key)) return;
    const level = AUTONOMY_LEVELS.at(Number(e.key) - 1);
    if (!level) return;
    e.preventDefault();
    choose(level);
  };

  const inactive = disabled || pending;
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
          <span className="truncate [@container(max-width:329px)]:hidden">
            {SHORT_LABELS[value]}
          </span>
        ) : (
          <span className={cn('truncate', !inactive && levelTone(value))}>
            {AUTONOMY_LABELS[value]}
          </span>
        )}
      </Chip>

      <Menu
        open={open}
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
          <Menu.Item
            key={level}
            checked={level === value}
            aria-describedby={level === value && consequence ? consequenceId : undefined}
            onSelect={() => {
              choose(level);
            }}
          >
            <span className="min-w-0 flex-1">
              <span className={cn('block', levelTone(level))}>{AUTONOMY_LABELS[level]}</span>
              <Menu.Description>{AUTONOMY_DESCRIPTIONS[level]}</Menu.Description>
            </span>
          </Menu.Item>
        ))}
        {/* What the chosen level means on this chat's harness. */}
        {consequence && <Menu.Note id={consequenceId}>{consequence}</Menu.Note>}
      </Menu>
    </>
  );
}
