import type { ReactNode } from 'react';
import { BellFilled, Repeat } from '@droidex/icons';
import type { BotReminder } from '@droidex/protocol';
import { cn } from '../../ui/cn';

/** A clock at its time, its name and when it comes. */
export function ReminderFace({
  reminder,
  when,
  whole = false,
}: {
  reminder: BotReminder;
  when: ReactNode;
  /** All of its name, and the rest of what it says. */
  whole?: boolean;
}) {
  const { at, repeat } = reminder;
  const { title, note } = headingOf(reminder);
  const isDue = at <= Date.now();
  return (
    <>
      {isDue ? <Ringing /> : <ClockFace at={at} />}
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            'text-body-strong text-primary',
            whole ? 'block break-words' : 'line-clamp-2',
          )}
        >
          {title}
        </span>
        <span className="mt-1 flex items-center gap-2 text-caption tabular-nums text-secondary">
          <span className="text-primary">{isDue ? 'Due now' : when}</span>
          {repeat !== undefined && (
            <>
              <Repeat className="size-icon-sm text-muted" aria-hidden="true" />
              {rhythm(repeat)}
            </>
          )}
        </span>
        {whole && note && (
          <span className="mt-2 block break-words text-body text-secondary">{note}</span>
        )}
      </span>
    </>
  );
}

/** Its name and the rest. One without a name goes by its first sentence, which "5 p.m. to" does not end. */
export function headingOf({ title, text }: BotReminder): { title: string; note?: string } {
  if (title) return { title, note: text };
  const [, first, rest] = /^(.+?)[.!?]\s+(?![\s\p{Ll}])(.+)$/su.exec(text) ?? [];
  return first ? { title: first, note: rest } : { title: text };
}

function rhythm(repeat: NonNullable<BotReminder['repeat']>): string {
  if (typeof repeat === 'number') return `Every ${String(repeat)} minutes`;
  return { daily: 'Every day', weekdays: 'Weekdays', weekly: 'Every week' }[repeat];
}

const TICKS = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];

/** A small clock that shows the reminder's time. */
function ClockFace({ at }: { at: number }) {
  const time = new Date(at);
  const minutes = time.getMinutes();
  const hand = (degrees: number) => ({ transform: `rotate(${String(degrees)} 20 20)` });
  return (
    <svg viewBox="0 0 40 40" width={40} height={40} className="shrink-0" aria-hidden="true">
      <circle cx="20" cy="20" r="20" className="fill-text" />
      {TICKS.map((degrees) => (
        <path
          key={degrees}
          d="M20 3.5v2"
          {...hand(degrees)}
          className="stroke-bg"
          strokeOpacity={degrees % 90 === 0 ? 0.9 : 0.35}
          strokeWidth="1.25"
          strokeLinecap="round"
        />
      ))}
      <g className="stroke-bg" strokeLinecap="round">
        <path
          d="M20 20V12"
          strokeWidth="2.5"
          {...hand((time.getHours() % 12) * 30 + minutes / 2)}
        />
        <path d="M20 20V8" strokeWidth="1.75" {...hand(minutes * 6)} />
      </g>
      <circle cx="20" cy="20" r="2.25" className="bot-reminder-pin" />
    </svg>
  );
}

/** Its time has come. */
function Ringing() {
  return (
    <span className="bot-accent-fill flex shrink-0 rounded-full p-3">
      <BellFilled className="bot-reminder-bell size-icon-md" aria-hidden="true" />
    </span>
  );
}
