// Shared layout primitives and controls for settings sections (SettingsPanel
// and the feature settings screens import these; keep them free of feature
// state).

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDown } from '@droidex/icons';
import { cn } from './ui/cn';
import { Card } from './ui/Card';
import { Collapse, FoldChevron } from './ui/Collapse';
import { useFound } from './ui/found';
import { PickedMark } from './ui/PickedMark';
import { Popover } from './ui/Popover';
import { ITEM_HIGHLIGHT, ITEM_ROW } from './ui/Menu';

/* ── settings row: label + description on the left, control on the right ── */
export function SettingRow({
  icon,
  label,
  description,
  switchControl = false,
  children,
}: {
  /** What the row is about, such as an app's own icon. */
  icon?: React.ReactNode;
  label: React.ReactNode;
  description?: React.ReactNode;
  /** The control is a `Switch`: it stays beside the text on a phone. */
  switchControl?: boolean;
  children?: React.ReactNode;
}) {
  const [ref, found] = useFound(label);
  // On a phone only a switch is narrow enough to sit beside the text; every
  // wider control drops under it, whatever the description's length.
  return (
    <div
      ref={ref}
      className={cn(
        'flex flex-wrap items-center justify-end gap-x-4 gap-y-3 px-4 py-3.5 transition-colors',
        found && 'bg-elevated/70',
        switchControl ? 'flex-nowrap' : 'phone:flex-col phone:items-stretch',
      )}
    >
      {/* The control drops under the text before it squeezes it into a thin column. */}
      <div
        className={cn(
          'flex min-w-0 flex-1 items-center gap-3',
          Boolean(description) && 'basis-48',
          !switchControl && 'phone:flex-none',
        )}
      >
        {icon}
        <div className="min-w-0">
          <div className="text-body text-primary">{label}</div>
          {description && (
            <div className="mt-0.5 text-caption text-pretty text-muted">{description}</div>
          )}
        </div>
      </div>
      {children}
    </div>
  );
}

/* ── stands in for a list of rows on their way ── */
export function LoadingRows({ label }: { label: string }) {
  return (
    <Card role="status" aria-label={label} className="skeleton-delayed">
      {(['34%', '42%'] as const).map((width) => (
        <div key={width} className="flex items-center gap-2.5 px-4 py-3.5">
          <div className="skeleton-block size-4 shrink-0 rounded-md" aria-hidden />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="skeleton-block h-3.5" style={{ width }} aria-hidden />
            <div className="skeleton-block h-2.5 w-40" aria-hidden />
          </div>
        </div>
      ))}
    </Card>
  );
}

/* ── a settings row that unfolds the rows it stands for ── */
export function SettingFold({
  label,
  summary,
  open,
  onToggle,
  children,
}: {
  label: string;
  /** What the folded rows hold, at the end of the line. */
  summary?: React.ReactNode;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="group flex w-full items-center gap-2 px-4 py-3.5 text-left transition-colors hover:bg-elevated/40 focus-visible:-outline-offset-2"
      >
        <span className="min-w-0 flex-1 truncate text-body text-primary">{label}</span>
        {summary && <span className="text-caption tabular-nums text-muted">{summary}</span>}
        <FoldChevron open={open} />
      </button>
      <Collapse open={open}>{children}</Collapse>
    </>
  );
}

/* ── preview card: a live thumbnail with its label, picked like a radio ── */
export function PreviewCard({
  label,
  active,
  radio = false,
  onClick,
  children,
}: {
  label: string;
  active: boolean;
  /** One of a `radiogroup`. */
  radio?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role={radio ? 'radio' : undefined}
      aria-checked={radio ? active : undefined}
      aria-pressed={radio ? undefined : active}
      onClick={onClick}
      className={`select-none rounded-lg p-2 text-left transition-colors duration-150 ease-out ${
        active ? 'bg-active' : 'bg-surface hover:bg-elevated'
      }`}
    >
      <div className="h-24 overflow-hidden rounded-md shadow-sm">{children}</div>
      <div className="mt-2 flex items-center justify-between px-0.5 pb-0.5">
        <span className={`text-label ${active ? 'text-primary' : 'text-secondary'}`}>{label}</span>
        {active && <PickedMark />}
      </div>
    </button>
  );
}

const ENABLED_OPTION = '[role="option"]:not([aria-disabled="true"])';

/* ── generic in-app dropdown (replaces native <select>) ── */
export interface DropdownOption {
  value: string;
  label: React.ReactNode;
  icon?: React.ReactNode;
  /** Why it cannot be chosen. It stays in the list, dimmed. */
  disabledReason?: string | undefined;
}

export function Dropdown({
  value,
  options,
  onChange,
  ariaLabel,
  placeholder = 'Select…',
  triggerIcon,
  width = 'w-44',
}: {
  value: string;
  options: DropdownOption[];
  onChange: (v: string) => void;
  /** Accessible name for the listbox popup (usually the field's label). */
  ariaLabel: string;
  placeholder?: string;
  triggerIcon?: React.ReactNode;
  width?: string;
}) {
  const [open, setOpen] = useState(false);
  const [minWidth, setMinWidth] = useState<number>();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const close = () => {
    setOpen(false);
  };

  // A listbox opens with focus on the selected option.
  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const selected =
      list?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]') ??
      list?.querySelector<HTMLElement>(ENABLED_OPTION);
    if (!list || !selected) return;
    selected.focus({ preventScroll: true });
    // The popover's position pass sizes the list after this effect runs, so
    // reveal the selected option once that pass has capped the list. Later
    // resizes must not pull the list back from where the user scrolled it.
    const observer = new ResizeObserver(() => {
      selected.scrollIntoView({ block: 'nearest' });
      if (list.scrollHeight > list.clientHeight) observer.disconnect();
    });
    observer.observe(list);
    return () => {
      observer.disconnect();
    };
  }, [open]);

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = Array.from(listRef.current?.querySelectorAll<HTMLElement>(ENABLED_OPTION) ?? []);
    if (items.length === 0) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === 'ArrowDown'
        ? items.at((index + 1) % items.length)
        : items.at((index - 1 + items.length) % items.length);
    next?.focus();
  };

  const sel = options.find((o) => o.value === value);

  return (
    <div className={width === 'w-full' ? 'w-full' : 'shrink-0'}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setMinWidth(triggerRef.current?.offsetWidth);
          setOpen((v) => !v);
        }}
        className={`${width} flex h-control-md select-none items-center justify-between gap-2 rounded-md px-3 text-body text-primary transition-colors duration-150 ease-out ${
          open ? 'bg-active' : 'bg-elevated hover:bg-active'
        }`}
      >
        <span className="flex min-w-0 items-center gap-2">
          {triggerIcon ?? sel?.icon}
          <span className="truncate">{sel?.label ?? placeholder}</span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className={`size-icon-sm shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      <Popover
        open={open}
        onClose={close}
        anchorRef={triggerRef}
        label={ariaLabel}
        style={{ minWidth }}
        className="max-w-80"
      >
        <div
          ref={listRef}
          role="listbox"
          aria-label={ariaLabel}
          onKeyDown={onListKeyDown}
          className="min-h-0 overflow-y-auto py-1.5 pl-1.5"
        >
          {options.map((o) => {
            const active = o.value === value;
            return (
              <button
                key={o.value}
                type="button"
                role="option"
                aria-selected={active}
                aria-disabled={o.disabledReason !== undefined}
                title={o.disabledReason}
                onClick={() => {
                  if (o.disabledReason) return;
                  onChange(o.value);
                  close();
                }}
                className={cn(
                  ITEM_ROW,
                  'text-primary',
                  !o.disabledReason && ITEM_HIGHLIGHT.pointer,
                )}
              >
                {o.icon}
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                {active && <PickedMark />}
              </button>
            );
          })}
        </div>
      </Popover>
    </div>
  );
}
