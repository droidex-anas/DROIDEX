import { useState } from 'react';
import type { BotReminder, BotSnapshot } from '@droidex/protocol';
import { Card } from '../../ui/Card';
import { OpensMark } from '../kit/BotCard';
import { comingTime } from './chatTime';
import { ReminderCalendar } from './ReminderCalendar';
import { ReminderFace } from './ReminderFace';
import { SettingsGroup } from './SettingsGroup';

/** How many show in the panel; the calendar has them all. */
const SHOWN = 3;

/** What it will come back to you about, the next one first. Each opens the calendar on its day. */
export function Reminders({ snapshot }: { snapshot: BotSnapshot }) {
  const { reminders } = snapshot;
  /** The one you opened, which the calendar starts on. */
  const [opened, setOpened] = useState<BotReminder | null>(null);
  const more = reminders.length - SHOWN;
  if (reminders.length === 0 && !opened) return null;
  return (
    <SettingsGroup title="Reminders">
      <ul className="flex flex-col gap-2 pt-1">
        {reminders.slice(0, SHOWN).map((reminder) => (
          <Card
            key={reminder.id}
            as="li"
            className="transition-colors duration-quick hover:bg-raised-hover"
          >
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => {
                setOpened(reminder);
              }}
              className="flex w-full items-center gap-3 rounded-xl p-3 text-left focus-visible:-outline-offset-2"
            >
              <ReminderFace reminder={reminder} when={comingTime(reminder.at)} />
              <OpensMark />
            </button>
          </Card>
        ))}
      </ul>
      {more > 0 && (
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => {
            setOpened(reminders[SHOWN]);
          }}
          className="mt-1 self-start rounded-md px-3 py-1 text-caption text-muted transition-colors duration-quick hover:text-primary"
        >
          {more} more
        </button>
      )}
      {opened && (
        <ReminderCalendar
          snapshot={snapshot}
          start={opened.at}
          onClose={() => {
            setOpened(null);
          }}
        />
      )}
    </SettingsGroup>
  );
}
