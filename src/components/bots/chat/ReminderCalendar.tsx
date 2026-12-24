import { useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { ChevronLeft, ChevronRight, X } from '@droidex/icons';
import type { BotReminder, BotSnapshot } from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import { Button } from '../../ui/Button';
import { cn } from '../../ui/cn';
import { Dialog, DialogTitle } from '../../ui/Dialog';
import { Tooltip } from '../../ui/Tooltip';
import { accentStyle } from '../accents';
import { accentOf, nameOf } from '../botView';
import { attempt } from './act';
import { cancelReply, closePanel } from './botUi';
import { dayTitle, formatTime, WEEKDAY } from './chatTime';
import { appendToDraft, CHAT_DRAFT } from './draft';
import { addDays, comingOn, monthDays, startOfDay, weekDays, type Coming } from './reminderDays';
import { headingOf, ReminderFace } from './ReminderFace';

const MONTH = new Intl.DateTimeFormat(undefined, { month: 'long' });
const LONG_DAY = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' });
const SHORT_WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const STEPS: Partial<Record<string, number>> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -7,
  ArrowDown: 7,
};
/** More than these on a day still show as this many marks. */
const MAX_MARKS = 3;

/** The calendar the bot keeps for you: a mark on each day it comes back, and what for beside it. */
export function ReminderCalendar({
  snapshot,
  start,
  onClose,
}: {
  snapshot: BotSnapshot;
  /** When the reminder you opened it from comes. */
  start: number;
  onClose: () => void;
}) {
  const { reminders } = snapshot;
  const today = startOfDay(Date.now());
  const [day, setDay] = useState(() => startOfDay(Math.max(start, today.getTime())));
  const [month, setMonth] = useState(day);
  const chosenRef = useRef<HTMLButtonElement>(null);
  const turnMonth = (by: number) => {
    setMonth(new Date(month.getFullYear(), month.getMonth() + by, 1));
  };
  /** Goes to a day and takes the focus there, at once as its month may not show yet. */
  const show = (next: Date) => {
    flushSync(() => {
      setDay(next);
      setMonth(next);
    });
    chosenRef.current?.focus();
  };
  const isThisMonth =
    month.getMonth() === today.getMonth() && month.getFullYear() === today.getFullYear();
  const ask = () => {
    const when = day.getTime() === today.getTime() ? 'today' : `on ${LONG_DAY.format(day)}`;
    // It is a message of its own, not your answer to a question.
    cancelReply();
    appendToDraft(CHAT_DRAFT, `Remind me ${when} to `);
    onClose();
    closePanel();
  };
  return (
    <Dialog
      size="content"
      onClose={onClose}
      initialFocusRef={chosenRef}
      style={accentStyle(accentOf(snapshot))}
      className="relative"
    >
      <DialogTitle className="sr-only">Reminders</DialogTitle>
      <div className="-m-6 flex min-h-0">
        <div className="flex-1 overflow-y-auto p-6">
          <header className="flex h-control-sm items-center gap-1 pl-3">
            <h3 className="flex-1 text-heading text-primary" aria-live="polite">
              {MONTH.format(month)}
              {month.getFullYear() !== today.getFullYear() && (
                <span className="text-muted"> {month.getFullYear()}</span>
              )}
            </h3>
            {!isThisMonth && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  show(today);
                }}
              >
                Today
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              icon={ChevronLeft}
              aria-label="The month before"
              onClick={() => {
                turnMonth(-1);
              }}
            />
            <Button
              variant="ghost"
              size="sm"
              icon={ChevronRight}
              aria-label="The next month"
              onClick={() => {
                turnMonth(1);
              }}
            />
          </header>
          <Month
            key={month.getMonth()}
            month={month}
            today={today}
            day={day}
            chosenRef={chosenRef}
            reminders={reminders}
            onDay={show}
          />
        </div>
        <Day
          day={day}
          coming={comingOnShown(reminders, day, today)}
          name={nameOf(snapshot)}
          onAsk={day < today ? undefined : ask}
        />
      </div>
      {/* Button sets its own `relative`, so the wrapper does the positioning. */}
      <div className="absolute right-3 top-3">
        <Button variant="ghost" size="sm" icon={X} aria-label="Close" onClick={onClose} />
      </div>
    </Dialog>
  );
}

/** Nothing comes on a day gone by: one that is due and not taken up yet waits today. */
function comingOnShown(reminders: BotReminder[], day: Date, today: Date): Coming[] {
  if (day < today) return [];
  if (day > today) return comingOn(reminders, day);
  const late = reminders.filter(({ at }) => at < today.getTime());
  const rest = reminders.filter((reminder) => !late.includes(reminder));
  return [...late.map((reminder) => ({ reminder, at: reminder.at })), ...comingOn(rest, today)];
}

function Month({
  month,
  today,
  day: chosen,
  chosenRef,
  reminders,
  onDay,
}: {
  month: Date;
  today: Date;
  day: Date;
  chosenRef: RefObject<HTMLButtonElement | null>;
  reminders: BotReminder[];
  onDay: (day: Date) => void;
}) {
  const days = monthDays(month);
  const holdsChosen = days.some((day) => day?.getTime() === chosen.getTime());
  const onKeyDown = (event: KeyboardEvent) => {
    const step = STEPS[event.key];
    if (step === undefined) return;
    event.preventDefault();
    onDay(addDays(holdsChosen ? chosen : month, step));
  };
  return (
    <div className="mt-4 animate-fade-in" onKeyDown={onKeyDown}>
      <div className="grid grid-cols-7">
        {weekDays().map((day) => (
          <span key={day.getDay()} className="text-center text-caption text-muted">
            <abbr title={WEEKDAY.format(day)} className="no-underline">
              {SHORT_WEEKDAY.format(day)}
            </abbr>
          </span>
        ))}
      </div>
      {/* Room for six weeks, so turning to a longer month moves nothing. */}
      <div className="mt-2 grid h-80 grid-cols-7 grid-rows-6">
        {days.map((day, index) => {
          if (!day) return <span key={`gap-${String(index)}`} />;
          const isToday = day.getTime() === today.getTime();
          const isChosen = day.getTime() === chosen.getTime();
          const marks = comingOnShown(reminders, day, today);
          return (
            <button
              key={day.getDate()}
              ref={isChosen ? chosenRef : undefined}
              type="button"
              tabIndex={isChosen || (!holdsChosen && day.getDate() === 1) ? 0 : -1}
              aria-current={isToday ? 'date' : undefined}
              aria-pressed={isChosen}
              aria-label={[
                LONG_DAY.format(day),
                marks.length > 0 &&
                  `${String(marks.length)} reminder${marks.length === 1 ? '' : 's'}`,
              ]
                .filter(Boolean)
                .join(', ')}
              onClick={() => {
                onDay(day);
              }}
              className="group flex flex-col items-center gap-1 rounded-lg pt-1 text-body tabular-nums"
            >
              <span
                className={cn(
                  'flex size-control-md items-center justify-center rounded-full transition-colors duration-quick',
                  isChosen ? 'bot-accent-fill font-semibold' : 'group-hover:bg-elevated',
                  !isChosen && (day < today ? 'text-muted' : 'text-primary'),
                  isToday && !isChosen && 'bot-calendar-today font-semibold',
                )}
              >
                {day.getDate()}
              </span>
              <span className="flex h-1 gap-1">
                {marks.slice(0, MAX_MARKS).map(({ reminder }) => (
                  <span key={reminder.id} className="bot-accent-fill size-1 rounded-full" />
                ))}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** What it comes back to you about on the day you chose. */
function Day({
  day,
  coming,
  name,
  onAsk,
}: {
  day: Date;
  coming: Coming[];
  name: string;
  /** Not for a day gone by. */
  onAsk?: () => void;
}) {
  return (
    <section
      aria-label={dayTitle(day)}
      className="flex w-80 shrink-0 flex-col rounded-r-lg bg-elevated/40 pt-6"
    >
      <h3 className="flex h-control-sm items-center px-6 pr-12 text-prose font-semibold text-primary">
        {dayTitle(day)}
      </h3>
      <div className="mt-4 min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {coming.length > 0 ? (
          <ul className="flex flex-col gap-1">
            {coming.map((one) => (
              <ComingItem key={one.reminder.id} coming={one} />
            ))}
          </ul>
        ) : (
          <p className="px-3 text-body text-muted">Nothing here{onAsk ? ' yet' : ''}.</p>
        )}
      </div>
      {onAsk && (
        <div className="p-6 pt-3">
          <Button size="sm" onClick={onAsk}>
            Ask {name} to remind you
          </Button>
        </div>
      )}
    </section>
  );
}

function ComingItem({ coming: { reminder, at } }: { coming: Coming }) {
  const remove = reminder.repeat === undefined ? 'Remove' : 'Remove every one';
  return (
    <li className="group flex gap-3 rounded-lg p-3">
      <ReminderFace reminder={{ ...reminder, at }} when={formatTime(at)} whole />
      <span className="opacity-0 transition-opacity duration-quick focus-within:opacity-100 group-hover:opacity-100">
        <Tooltip label={remove}>
          <Button
            variant="ghost"
            size="sm"
            icon={X}
            aria-label={`${remove}: ${headingOf(reminder).title}`}
            onClick={() => {
              void attempt(bot.cancelReminder(reminder.id));
            }}
          />
        </Tooltip>
      </span>
    </li>
  );
}
