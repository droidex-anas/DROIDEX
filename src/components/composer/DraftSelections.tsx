import { useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { X } from '@droidex/icons';

const SKILL = 'var(--skill)';

// gap-2 between selections, and the space between the last one and the first
// word of the draft.
const GAP_PX = 8;
const TRAILING_SPACE_PX = 8;
// Above this share of the line, an indent would leave too little room to type,
// so the selections take a line of their own instead.
const MAX_LINE_SHARE = 0.55;
// The composer's field sets the insets its draft has.
const FLOATING_STYLE = {
  color: SKILL,
  top: 'var(--composer-pad)',
  left: 'var(--composer-lead)',
  transition: 'top 240ms var(--ease-smooth-out), left 240ms var(--ease-smooth-out)',
};
const ROW_STYLE = {
  color: SKILL,
  paddingTop: 'var(--composer-pad)',
  paddingLeft: 'var(--composer-lead)',
  paddingRight: 'var(--composer-trail)',
};

export interface DraftSelection {
  key: string;
  // Sized through className by the row; a mark may carry its own colour, like
  // the Visualize pie. A skill has none: its slash name says what it is.
  icon?: ComponentType<{ className?: string }>;
  /** A picture in the icon's place, such as a picked element's crop. */
  thumbnail?: ReactNode;
  label: string;
  removeLabel: string;
  onRemove: () => void;
}

// The skills and plugins the next prompt carries, painted onto the first line of
// the draft: the caret sits right after them, typing continues from there, and
// Backspace at the start of the draft takes the last one off whole.
//
// They cannot be textarea text, since a textarea gives its whole value one
// colour, so this row floats over the first line and reports the width that line
// must be indented by. Colour comes from --skill, the blue the transcript
// gives an invoked skill, so a selection looks the same before and after it is
// sent.
export function DraftSelections({
  items,
  onWidthChange,
}: {
  items: readonly DraftSelection[];
  onWidthChange: (width: number) => void;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [sharesFirstLine, setSharesFirstLine] = useState(true);

  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) {
      onWidthChange(0);
      return;
    }
    const measure = () => {
      const selections = Array.from(row.children, (child) =>
        child instanceof HTMLElement ? child.offsetWidth : 0,
      );
      const needed =
        selections.reduce((total, width) => total + width, 0) +
        GAP_PX * Math.max(0, selections.length - 1) +
        TRAILING_SPACE_PX;
      // Labels ellipsize at a fixed width, so a selection measures the same in
      // either layout and this choice cannot oscillate between them.
      const line = row.offsetParent instanceof HTMLElement ? row.offsetParent.clientWidth : 0;
      const fits = needed <= line * MAX_LINE_SHARE;
      setSharesFirstLine(fits);
      onWidthChange(fits ? needed : 0);
    };
    measure();
    const observer = new ResizeObserver(measure);
    // The row for labels and the font size setting; the line it sits on
    // because a narrower composer can stop the selections from fitting.
    observer.observe(row);
    if (row.offsetParent instanceof HTMLElement) observer.observe(row.offsetParent);
    return () => {
      observer.disconnect();
    };
  }, [items, onWidthChange]);

  if (items.length === 0) return null;
  return (
    <div
      ref={rowRef}
      // Sharing the line means floating over it: the field's insets and
      // text-prose's line box match the draft's first line. Too wide for that, and the
      // selections become an ordinary row above the draft.
      className={
        sharesFirstLine
          ? 'pointer-events-none absolute z-10 flex items-center gap-2 text-prose font-medium'
          : 'flex flex-wrap items-center gap-2 text-prose font-medium'
      }
      style={sharesFirstLine ? FLOATING_STYLE : ROW_STYLE}
    >
      {items.map((item) => {
        const Icon = item.icon;
        const mark = item.thumbnail ?? (Icon && <Icon className="size-icon-md" />);
        return (
          // Backspace removes the selection, and so does clicking it. Under the
          // pointer the icon becomes an ✕ to say so, or a selection without one
          // is struck through, which keeps the removal affordance out of the
          // indent: anything that appeared on hover would either widen the row or
          // land on top of the draft text.
          <button
            key={item.key}
            onClick={item.onRemove}
            className="group pointer-events-auto flex min-w-0 items-center gap-2 rounded-md"
            aria-label={item.removeLabel}
          >
            {mark && (
              <span className="relative flex shrink-0 items-center justify-center">
                <span className="flex transition-opacity group-hover:opacity-0">{mark}</span>
                <X className="absolute size-icon-md opacity-0 transition-opacity group-hover:opacity-100" />
              </span>
            )}
            <span className={`max-w-64 truncate ${mark ? '' : 'group-hover:line-through'}`}>
              {item.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
