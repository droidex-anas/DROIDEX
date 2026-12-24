import { useState } from 'react';
import { BellFilled, Repeat } from '@droidex/icons';
import type { BotReminder } from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { cn } from '../../ui/cn';
import { Collapse, FoldChevron } from '../../ui/Collapse';
import { attempt } from './act';
import { comingTime } from './chatTime';
import { SettingsGroup } from './SettingsGroup';

/** What it will come back to you about, the next one first. You ask it for these in the chat. */
export function Reminders({ reminders }: { reminders: BotReminder[] }) {
  return (
    <SettingsGroup title="Reminders">
      <ul className="flex flex-col gap-2 pt-1">
        {reminders.map((reminder) => (
          <ReminderCard key={reminder.id} reminder={reminder} />
        ))}
      </ul>
    </SettingsGroup>
  );
}

/** One reminder: a clock at its time, its name and when. The rest unfolds from it. */
function ReminderCard({ reminder }: { reminder: BotReminder }) {
  const [open, setOpen] = useState(false);
  const { at, repeat } = reminder;
  const { title, note } = headingOf(reminder);
  const isDue = at <= Date.now();
  return (
    <Card
      as="li"
      className={cn('transition-colors duration-quick ease-out', !open && 'hover:bg-raised-hover')}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
        className="group flex w-full items-center gap-3 rounded-xl p-3 text-left focus-visible:-outline-offset-2"
      >
        {isDue ? <Ringing /> : <ClockFace at={at} />}
        <span className="min-w-0 flex-1">
          <span className={cn('text-body-strong text-primary', open ? 'block' : 'line-clamp-2')}>
            {title}
          </span>
          <span className="mt-1 flex items-center gap-1.5 text-caption tabular-nums text-secondary">
            <span className="text-primary">{isDue ? 'Due now' : comingTime(at)}</span>
            {repeat !== undefined && (
              <>
                <Repeat className="ml-0.5 size-icon-sm text-muted" aria-hidden="true" />
                {rhythm(repeat)}
              </>
            )}
          </span>
        </span>
        <FoldChevron open={open} />
      </button>
      <Collapse open={open}>
        <div className="flex flex-col items-start gap-3 pb-3 pl-16 pr-3">
          {note && <p className="break-words text-body text-secondary">{note}</p>}
          <Button
            size="sm"
            aria-label={`Remove: ${title}`}
            onClick={() => {
              void attempt(bot.cancelReminder(reminder.id));
            }}
          >
            Remove
          </Button>
        </div>
      </Collapse>
    </Card>
  );
}

/** Its name and the rest. One without a name goes by its first sentence. */
function headingOf({ title, text }: BotReminder): { title: string; note?: string } {
  if (title) return { title, note: text };
  const [, first, rest] = /^(.+?)[.!?]\s+(.+)$/s.exec(text) ?? [];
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
    <svg viewBox="0 0 40 40" className="size-10 shrink-0" aria-hidden="true">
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
    <span className="bot-accent-fill flex size-10 shrink-0 items-center justify-center rounded-full">
      <BellFilled className="bot-reminder-bell size-icon-lg" aria-hidden="true" />
    </span>
  );
}
