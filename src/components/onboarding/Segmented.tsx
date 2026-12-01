import { useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
  /** Why the option can't be picked; set, it disables the option. */
  disabledReason?: string | undefined;
}

function arrowStep(key: string): number {
  if (key === 'ArrowRight' || key === 'ArrowDown') return 1;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return -1;
  return 0;
}

function gridTracks(count: number): number {
  if (count === 4) return 2;
  if (count % 3 === 0) return 3;
  return 6;
}

// Rows of three stay balanced until a remainder of 1 or 2 would leave an empty
// corner; pairing the final 2 or 4 options in halves fills the track evenly.
function itemSpan(index: number, count: number): number | undefined {
  if (count <= 4 || count % 3 === 0) return undefined;
  const halfRowItems = count % 3 === 1 ? 4 : 2;
  return index >= count - halfRowItems ? 3 : 2;
}

/** Equal segments with a pill that slides to the choice, wrapping into balanced rows past three. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: SegmentOption<T>[];
  onChange: (value: T) => void;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const count = options.length;
  const multiline = count > 3;
  const index = options.findIndex((option) => option.value === value);
  // With nothing picked, the first enabled segment holds the tab stop so the
  // group stays reachable from the keyboard.
  const focusIndex =
    index >= 0 ? index : options.findIndex((option) => option.disabledReason === undefined);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = arrowStep(event.key);
    if (step === 0) return;
    event.preventDefault();
    for (let k = 1; k < count; k++) {
      const next = (((focusIndex + step * k) % count) + count) % count;
      const option = options.at(next);
      if (!option || option.disabledReason !== undefined) continue;
      onChange(option.value);
      buttons.current[next]?.focus();
      return;
    }
  }

  return (
    <div
      role="radiogroup"
      aria-label={label}
      data-multiline={multiline ? '' : undefined}
      className="ob-segments"
      style={{ '--ob-count': multiline ? gridTracks(count) : count } as CSSProperties}
      onKeyDown={onKeyDown}
    >
      {!multiline && index >= 0 && (
        <span
          className="ob-segment-pill"
          aria-hidden="true"
          style={{ '--ob-index': index } as CSSProperties}
        />
      )}
      {options.map((option, i) => {
        const span = multiline ? itemSpan(i, count) : undefined;
        return (
          <button
            key={option.value}
            ref={(element) => {
              buttons.current[i] = element;
            }}
            type="button"
            role="radio"
            aria-checked={i === index}
            tabIndex={i === focusIndex ? 0 : -1}
            disabled={option.disabledReason !== undefined}
            title={option.disabledReason}
            className="ob-segment text-label"
            style={span ? { gridColumn: `span ${String(span)}` } : undefined}
            onClick={() => {
              onChange(option.value);
            }}
          >
            {option.icon}
            <span className="truncate">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
