import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import {
  activityCalendar,
  dateFromDayKey,
  heatFill,
  heatLevel,
  type ActivityDay,
  type CalendarDay,
} from './activityCalendar';
import { formatTokens } from './usageFormat';

type Period = 'Daily' | 'Weekly' | 'Cumulative';
const PERIODS = (['Daily', 'Weekly', 'Cumulative'] as const).map((value) => ({
  value,
  label: value,
}));

const YEAR_WEEKS = 53;
const CELL_PX = 10;
// Cells at least this far apart; what is left of the width goes into the gaps.
const MIN_PITCH_PX = 12;
const MONTHS_PX = 24;
const EMPTY_FILL = 'var(--elevated)';

interface Week {
  days: CalendarDay[];
  tokens: number;
  /** Every token up to the end of this week. */
  cumulative: number;
}

function weeksOf(days: readonly CalendarDay[]): Week[] {
  let cumulative = 0;
  return Array.from({ length: days.length / 7 }, (_, index) => {
    const week = days.slice(index * 7, index * 7 + 7);
    const tokens = week.reduce((sum, day) => sum + day.tokens, 0);
    cumulative += tokens;
    return { days: week, tokens, cumulative };
  });
}

function shortDate(date: Date): string {
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** The weeks that fit, newest last, spread edge to edge: the year on a page, half of it on a phone. */
function useWeekColumns() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(YEAR_WEEKS * MIN_PITCH_PX);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      setWidth(element.clientWidth);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);
  const fit = Math.floor((width - CELL_PX) / MIN_PITCH_PX) + 1;
  const weeks = Math.min(YEAR_WEEKS, Math.max(2, fit));
  return { ref, weeks, pitch: (width - CELL_PX) / (weeks - 1) };
}

/** What the pointed day holds, over its cell and never past the map's edges. */
function ActivityTip({ text, x, y, width }: { text: string; x: number; y: number; width: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [half, setHalf] = useState(0);
  useLayoutEffect(() => {
    setHalf((ref.current?.offsetWidth ?? 0) / 2);
  }, [text]);
  const left = Math.min(width - half, Math.max(half, x));
  return (
    <div
      ref={ref}
      aria-live="polite"
      className="floating-layer pointer-events-none absolute left-0 top-0 z-10 w-max rounded-md bg-raised px-2 py-1 text-caption tabular-nums text-primary shadow-md transition-transform duration-quick ease-out motion-reduce:transition-none"
      style={{ transform: `translate(${String(left - half)}px, calc(${String(y - 8)}px - 100%))` }}
    >
      {text}
    </div>
  );
}

export interface Activity {
  days: readonly ActivityDay[];
  /** Whether any agent said how many tokens it used. */
  reported: boolean;
}

/**
 * The year's tokens as a day map, or as weekly or running totals on the same
 * columns. Without activity it stands empty at its full size, under `status`.
 */
export function ProfileActivity({
  activity,
  today,
  color,
  status,
}: {
  activity: Activity | null;
  /** The day the year ends on, as a day key. */
  today: string;
  color: string;
  /** What to say while there are no tokens to describe. */
  status: string;
}) {
  const [period, setPeriod] = useState<Period>('Daily');
  // The day under the pointer or the arrow keys, as an index into the shown days.
  const [pointed, setPointed] = useState<number | null>(null);
  const { ref, weeks, pitch } = useWeekColumns();
  // Half pixels stay sharp on the screens this is seen on; anything finer blurs.
  const at = (step: number) => Math.round(step * pitch * 2) / 2;
  const mapHeight = at(6) + CELL_PX;
  const readoutId = useId();
  const reported = activity?.reported ?? false;
  const year = useMemo(
    () => weeksOf(activityCalendar(activity?.days ?? [], dateFromDayKey(today), YEAR_WEEKS)),
    [activity?.days, today],
  );
  const recorded = useMemo(() => new Set(activity?.days.map((day) => day.date)), [activity?.days]);
  const { shown, days, lastDay, peakDay, peakWeekly, peakCumulative } = useMemo(() => {
    const visibleWeeks = year.slice(-weeks);
    const visibleDays = visibleWeeks.flatMap((week) => week.days);
    return {
      shown: visibleWeeks,
      days: visibleDays,
      lastDay: visibleDays.findLastIndex((day) => !day.future),
      peakDay: Math.max(...visibleDays.map((day) => day.tokens)),
      peakWeekly: Math.max(...visibleWeeks.map((week) => week.tokens)),
      peakCumulative: Math.max(...visibleWeeks.map((week) => week.cumulative)),
    };
  }, [year, weeks]);
  const total = year[year.length - 1].cumulative;
  const columnValue = (week: Week) => (period === 'Weekly' ? week.tokens : week.cumulative);
  const peakColumn = period === 'Weekly' ? peakWeekly : peakCumulative;

  const describeDay = (day: CalendarDay) => {
    if (reported) return `${formatTokens(day.tokens)} tokens on ${shortDate(day.date)}`;
    return recorded.has(day.key)
      ? `Active on ${shortDate(day.date)}, tokens not reported`
      : `No activity on ${shortDate(day.date)}`;
  };
  const describe = (index: number) => {
    const week = shown[Math.floor(index / 7)];
    if (period === 'Daily') return describeDay(days[index]);
    if (period === 'Weekly') {
      return `${formatTokens(week.tokens)} tokens in the week of ${shortDate(week.days[0].date)}`;
    }
    const end = week.days.findLast((day) => !day.future) ?? week.days[0];
    return `${formatTokens(week.cumulative)} tokens by ${shortDate(end.date)}`;
  };
  const summary = reported ? `${formatTokens(total)} tokens in the last year` : status;
  const tip = activity && pointed !== null && pointed <= lastDay ? pointed : null;

  const onKeyDown = (event: KeyboardEvent) => {
    const week = period === 'Daily' ? 1 : 7;
    const steps: Partial<Record<string, number>> = {
      ArrowLeft: -7,
      ArrowRight: 7,
      ArrowUp: -week,
      ArrowDown: week,
      Home: -Infinity,
      End: Infinity,
    };
    const step = steps[event.key];
    if (step === undefined) return;
    event.preventDefault();
    setPointed((from) => Math.min(lastDay, Math.max(0, (from ?? lastDay) + step)));
  };

  const width = at(weeks - 1) + CELL_PX;
  const height = mapHeight + MONTHS_PX;
  return (
    <section aria-label="Token activity">
      <SectionHeader
        title="Activity"
        action={
          <SegmentedControl
            size="sm"
            label="Token activity by"
            options={PERIODS}
            value={period}
            onChange={setPeriod}
            disabled={!reported}
          />
        }
      />
      <div ref={ref} className="relative mt-1">
        {tip !== null && (
          <ActivityTip
            text={describe(tip)}
            x={at(Math.floor(tip / 7)) + CELL_PX / 2}
            y={period === 'Daily' ? at(tip % 7) : 0}
            width={width}
          />
        )}
        <svg
          role="img"
          aria-label="Token activity map"
          aria-describedby={readoutId}
          tabIndex={activity ? 0 : -1}
          width={width}
          height={height}
          viewBox={`0 0 ${String(width)} ${String(height)}`}
          className="block touch-manipulation overflow-visible rounded-md"
          onKeyDown={onKeyDown}
          onBlur={() => {
            setPointed(null);
          }}
          onPointerMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            const y = event.clientY - box.top;
            const column = Math.floor((event.clientX - box.left) / pitch);
            const row = Math.floor(y / pitch);
            const index = column * 7 + Math.min(6, Math.max(0, row));
            setPointed(y >= 0 && y <= mapHeight && column >= 0 && index <= lastDay ? index : null);
          }}
          onPointerLeave={(event) => {
            // A finger's tap leaves its day read out.
            if (event.pointerType !== 'touch') setPointed(null);
          }}
        >
          {period === 'Daily'
            ? days.map((day, index) =>
                day.future ? null : (
                  <rect
                    key={day.key}
                    x={at(Math.floor(index / 7))}
                    y={at(index % 7)}
                    width={CELL_PX}
                    height={CELL_PX}
                    rx={2.5}
                    fill={heatFill(
                      reported ? heatLevel(day.tokens, peakDay) : recorded.has(day.key) ? 2 : 0,
                      color,
                      EMPTY_FILL,
                    )}
                    opacity={pointed === null || pointed === index ? 1 : 0.7}
                    className="transition-opacity duration-quick"
                  />
                ),
              )
            : shown.map((week, index) => {
                const value = columnValue(week);
                const barHeight = value > 0 ? Math.max(3, (value / peakColumn) * mapHeight) : 0;
                const isPointed = pointed !== null && Math.floor(pointed / 7) === index;
                return (
                  <g key={week.days[0].key}>
                    <rect
                      x={at(index)}
                      width={CELL_PX}
                      height={mapHeight}
                      rx={2.5}
                      fill={EMPTY_FILL}
                      opacity={0.6}
                    />
                    <rect
                      x={at(index)}
                      width={CELL_PX}
                      rx={2.5}
                      fill={color}
                      opacity={pointed === null || isPointed ? 0.94 : 0.6}
                      style={{ y: mapHeight - barHeight, height: barHeight }}
                      className="transition-all duration-fast ease-smooth-out motion-reduce:transition-none"
                    />
                  </g>
                );
              })}
          {shown.map((week, index) => {
            const first = week.days.find((day) => day.date.getDate() === 1);
            // A name needs two columns, so the last column shows none.
            if (!first || index > shown.length - 2) return null;
            return (
              <text
                key={first.key}
                x={at(index)}
                y={mapHeight + 18}
                fill="var(--text-muted)"
                className="select-none text-caption"
              >
                {first.date.toLocaleDateString(undefined, { month: 'short' })}
              </text>
            );
          })}
        </svg>
      </div>
      <p id={readoutId} className="mt-3 text-caption tabular-nums text-muted">
        {summary}
      </p>
    </section>
  );
}
