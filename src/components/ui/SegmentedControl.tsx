// One choice among a few, side by side on one track: radio segments
// (SegmentedControl) or the tabs over one panel (Tabs). The arrows move the
// choice, as native radios and WAI-ARIA tabs do, and a pick slides the thumb
// over from the segment it left.

import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Side } from '@floating-ui/react';
import { Ellipsis, type IconComponent } from '@droidex/icons';
import { EASE_SMOOTH_OUT, TRANSITION, prefersReducedMotion } from '../../lib/motion';
import { cn } from './cn';
import { Menu } from './Menu';
import { navigationIndex } from './menuKeys';
import { Tooltip } from './Tooltip';

export interface Segment<T extends string | number> {
  value: T;
  /** The icon's accessible name and tooltip, a text face's tooltip, or else the face itself. */
  label: string;
  /** The face of an icon-less segment, which names it; defaults to the label. */
  text?: string;
  icon?: IconComponent;
  /** A brand mark drawn in its own colours, in place of an icon. */
  mark?: ReactNode;
  /** Extra classes for the icon, such as a flip for a reversed direction. */
  iconClassName?: string;
  /** Tabular figures for a numeric text face. */
  numeric?: boolean;
  /** After the face, such as a count. */
  trailing?: ReactNode;
  /** Cannot be chosen now: dimmed and skipped by the arrows, its label saying why. */
  disabled?: boolean;
}

/** A ⋯ segment ending the row, with a menu of the choices its segments leave out. */
export interface MoreSegments {
  label: string;
  options: readonly Segment<string>[];
  /** Chosen when it is one of these options; the row's own value is then ''. */
  value: string;
  onChange: (value: string) => void;
}

interface TrackProps<T extends string | number> {
  /** Names the group. */
  label: string;
  options: readonly Segment<T>[];
  /** The chosen value, or '' when no segment is chosen. */
  value: T | '';
  onChange: (value: T) => void;
  /** `sm` in dense panels and beside small buttons, `md` beside buttons and fields. */
  size?: 'sm' | 'md';
  /** Stretches across its container, the segments sharing the width. */
  fill?: boolean;
  /** Shows the value but takes no picks, as a read-only panel does. */
  disabled?: boolean;
  /** The chosen icon segment shows its word beside its icon, so many choices fit one row. */
  nameChosen?: boolean;
  /** A pick on the chosen segment still chooses it, for a picker whose shown
  value can be an unsaved fallback the pick makes sticky. */
  reselectable?: boolean;
  /** Where the segments' tooltips open: `bottom` in a top row. */
  tooltipPlacement?: Side;
  /** Layout only. */
  className?: string;
}

const TRACK_HEIGHT = { sm: 'h-control-sm', md: 'h-control-md' };
const THUMB_SLIDE = {
  duration: TRANSITION.move.duration * 1000,
  easing: `cubic-bezier(${EASE_SMOOTH_OUT.join(', ')})`,
};

export function SegmentedControl<T extends string | number>({
  more,
  ...track
}: TrackProps<T> & { more?: MoreSegments }) {
  return <Track {...track} role="radio" more={more} />;
}

export function Tabs<T extends string | number>({
  tabId,
  panelId,
  ...track
}: TrackProps<T> & { tabId: (value: T) => string; panelId: string }) {
  return <Track {...track} role="tab" tabId={tabId} panelId={panelId} />;
}

function Track<T extends string | number>({
  role,
  label,
  options,
  value,
  onChange,
  size = 'sm',
  fill = false,
  disabled = false,
  tooltipPlacement,
  nameChosen = false,
  reselectable = false,
  className,
  tabId,
  panelId,
  more,
}: TrackProps<T> & {
  role: 'radio' | 'tab';
  tabId?: (value: T) => string;
  panelId?: string;
  more?: MoreSegments;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  // Where the thumb and the icons stood when a pick moved them; a change from
  // elsewhere just lands.
  const leavingRef = useRef<{ thumb: DOMRect | undefined; faces: number[] } | null>(null);
  const current = options.findIndex((option) => option.value === value);
  const hasIcons = options.some((option) => option.icon !== undefined || option.mark !== undefined);

  useLayoutEffect(() => {
    const from = leavingRef.current;
    leavingRef.current = null;
    const track = trackRef.current;
    if (!from || !track || prefersReducedMotion()) return;
    const thumb = track.querySelector<HTMLElement>('[data-thumb]');
    if (from.thumb && thumb) {
      const to = thumb.getBoundingClientRect();
      const scale = from.thumb.width / to.width;
      thumb.animate(
        {
          transform: [
            `translateX(${String(from.thumb.left - to.left)}px) scaleX(${String(scale)})`,
            'none',
          ],
        },
        THUMB_SLIDE,
      );
    }
    // A named choice widens its segment, so the icons beside it glide to their new places.
    track.querySelectorAll<HTMLElement>('[data-face]').forEach((face, index) => {
      const shift = (from.faces[index] ?? 0) - face.getBoundingClientRect().left;
      if (Math.abs(shift) > 0.5)
        face.animate({ transform: [`translateX(${String(shift)}px)`, 'none'] }, THUMB_SLIDE);
    });
    track.querySelector('[data-word]')?.animate({ opacity: [0, 1] }, THUMB_SLIDE);
  }, [value, more?.value]);

  const noteThumb = () => {
    const track = trackRef.current;
    leavingRef.current = {
      thumb: track?.querySelector('[data-thumb]')?.getBoundingClientRect(),
      faces: Array.from(
        track?.querySelectorAll('[data-face]') ?? [],
        (face) => face.getBoundingClientRect().left,
      ),
    };
  };
  const choose = (next: T) => {
    noteThumb();
    onChange(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const segments = Array.from(
      groupRef.current?.querySelectorAll<HTMLElement>(`[role="${role}"]`) ?? [],
    );
    // The arrows step from the focused segment: a shortcut may have moved the
    // choice while focus stayed. One that cannot be chosen only takes focus,
    // so its reason is there to read.
    const from = current === -1 ? -1 : segments.findIndex((segment) => segment === event.target);
    const step = stepIndex(event.key, from, options.length, role === 'radio');
    if (step === null) return;
    event.preventDefault();
    const target = options.at(step);
    if (disabled || !target) return;
    if (!target.disabled && target.value !== value) choose(target.value);
    segments[step]?.focus();
  };

  return (
    <div
      ref={trackRef}
      className={cn(
        fill ? 'flex' : 'inline-flex',
        'items-stretch gap-0.5 rounded-md bg-elevated p-0.5',
        TRACK_HEIGHT[size],
        className,
      )}
    >
      <div
        ref={groupRef}
        role={role === 'radio' ? 'radiogroup' : 'tablist'}
        aria-label={label}
        onKeyDown={onKeyDown}
        className="flex min-w-0 flex-1 items-stretch gap-0.5"
      >
        {options.map((option, index) => {
          const chosen = index === current;
          const numeric = option.numeric ?? typeof option.value === 'number';
          const glyph = option.icon !== undefined || option.mark !== undefined;
          const named = glyph && nameChosen && chosen;
          const off = disabled || option.disabled === true;
          const button = (
            <button
              type="button"
              role={role}
              aria-checked={role === 'radio' ? chosen : undefined}
              aria-selected={role === 'tab' ? chosen : undefined}
              id={tabId?.(option.value)}
              aria-controls={panelId}
              aria-label={glyph ? option.label : undefined}
              aria-disabled={off || undefined}
              tabIndex={chosen || (current === -1 && index === 0) ? 0 : -1}
              onClick={() => {
                if (!off && (!chosen || reselectable)) choose(option.value);
              }}
              className={cn(
                segmentClass(chosen, off, padding(fill, glyph && !named)),
                numeric && 'tabular-nums',
                option.disabled && 'cursor-not-allowed opacity-40',
              )}
            >
              {faceOf(option, fill, named)}
              {option.trailing}
              {chosen && <Thumb />}
            </button>
          );
          // Icons share the row; among them a word takes only its own width.
          const width =
            (glyph && !named) || (fill && !hasIcons) ? 'flex min-w-0 flex-1' : 'flex shrink-0';
          return glyph || option.text !== undefined ? (
            <Tooltip
              key={option.value}
              label={option.label}
              placement={tooltipPlacement}
              className={width}
            >
              {button}
            </Tooltip>
          ) : (
            <span key={option.value} className={width}>
              {button}
            </span>
          );
        })}
      </div>
      {more && (
        <MoreSegment
          more={more}
          disabled={disabled}
          tooltipPlacement={tooltipPlacement}
          onPick={(next) => {
            noteThumb();
            more.onChange(next);
          }}
        />
      )}
    </div>
  );
}

function MoreSegment({
  more,
  disabled,
  tooltipPlacement,
  onPick,
}: {
  more: MoreSegments;
  disabled: boolean;
  tooltipPlacement?: Side;
  onPick: (value: string) => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const chosen = more.options.find((option) => option.value === more.value);
  return (
    <>
      <Tooltip
        label={chosen?.label ?? more.label}
        placement={tooltipPlacement}
        className="flex min-w-7 shrink-0"
      >
        <button
          ref={anchor}
          type="button"
          aria-label={chosen ? `${more.label}, now ${chosen.text ?? chosen.label}` : more.label}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-disabled={disabled || undefined}
          onClick={() => {
            if (!disabled) setOpen((was) => !was);
          }}
          className={segmentClass(chosen !== undefined, disabled, 'px-1')}
        >
          <Ellipsis aria-hidden className="size-icon-sm" />
          {chosen && <Thumb />}
        </button>
      </Tooltip>
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={anchor}
        label={more.label}
        width={160}
        placement="bottom-end"
      >
        {more.options.map((option) => (
          <Menu.Item
            key={option.value}
            checked={option === chosen}
            onSelect={() => {
              if (option !== chosen) onPick(option.value);
            }}
          >
            <span className="flex-1 truncate">{option.text ?? option.label}</span>
          </Menu.Item>
        ))}
      </Menu>
    </>
  );
}

// Light rungs sit too close in tone to mark the choice, so there it lifts as a raised pill.
function Thumb() {
  return (
    <span
      data-thumb
      aria-hidden
      className="absolute inset-0 -z-10 origin-left rounded-sm bg-raised shadow-sm dark:bg-active"
    />
  );
}

function faceOf<T extends string | number>(
  option: Segment<T>,
  fill: boolean,
  named: boolean,
): ReactNode {
  const text = option.text ?? option.label;
  if (option.icon || option.mark) {
    return (
      <>
        <span data-face className="flex shrink-0">
          {option.mark ??
            (option.icon && (
              <option.icon aria-hidden className={cn('size-icon-sm', option.iconClassName)} />
            ))}
        </span>
        {named && (
          <span data-word className="truncate">
            {text}
          </span>
        )}
      </>
    );
  }
  // Only a shared row can squeeze a face, so only there does it need a box to truncate in.
  return fill ? <span className="truncate">{text}</span> : text;
}

function padding(fill: boolean, icon: boolean): string {
  if (icon) return fill ? 'px-1' : 'px-1.5';
  return fill ? 'px-1.5' : 'px-2.5';
}

function segmentClass(chosen: boolean, disabled: boolean, inset: string): string {
  return cn(
    'relative isolate flex h-full w-full min-w-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-sm text-label transition-colors duration-quick ease-smooth-out',
    // The hit area takes the track's padding and gaps, so a 28px track is 28px to click.
    'after:absolute after:-inset-x-px after:-inset-y-0.5',
    inset,
    chosen ? 'text-primary' : 'text-muted',
    !disabled && 'cursor-pointer hover:text-primary',
  );
}

// Where an arrow, Home or End moves the choice. `from` is -1 when nothing is
// chosen, so forward starts at the first segment and back at the last.
// Right and Left step as a menu's Down and Up do; only radios also take Down and Up.
const ACROSS: Partial<Record<string, string>> = { ArrowRight: 'ArrowDown', ArrowLeft: 'ArrowUp' };

function stepIndex(key: string, from: number, count: number, vertical: boolean): number | null {
  if (!vertical && (key === 'ArrowDown' || key === 'ArrowUp')) return null;
  return navigationIndex(ACROSS[key] ?? key, from, count);
}
