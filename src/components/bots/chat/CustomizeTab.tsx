import { useEffect, useState, type KeyboardEvent } from 'react';
import { Brain, Notebook, X } from '@droidex/icons';
import { BOT_MEMORY_ITEM_LIMIT, type BotReminder, type BotSnapshot } from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import { Button } from '../../ui/Button';
import { Collapse, FoldChevron } from '../../ui/Collapse';
import { Row } from '../../ui/Row';
import { BotGlyph } from '../BotGlyph';
import { lookOf } from '../botView';
import { OpensMark } from '../kit/BotCard';
import { AccentPicker } from './AccentPicker';
import { attempt } from './act';
import { openDialog } from './botUi';
import { comingTime } from './chatTime';
import { DelegationSettings } from './DelegationSettings';
import { SettingsGroup } from './SettingsGroup';
import { ThinksWith } from './ThinksWith';

/** How the bot works for you: who it is, what it thinks with, and what it may use. */
export function CustomizeTab({ snapshot }: { snapshot: BotSnapshot }) {
  // Signing in somewhere and what your plans have left are only read when asked for.
  useEffect(() => {
    bot.refresh().catch(() => undefined);
  }, []);
  return (
    <div className="flex flex-col gap-5 pt-1">
      <SettingsGroup>
        <Row
          icon={<BotGlyph look={lookOf(snapshot)} mood="idle" />}
          label="Character"
          trailing={<OpensMark />}
          onClick={() => {
            openDialog('character');
          }}
        />
        <Row
          icon={<Notebook />}
          label="Instructions"
          trailing={<OpensMark />}
          onClick={() => {
            openDialog('instructions');
          }}
        />
      </SettingsGroup>
      <AccentPicker snapshot={snapshot} />
      <ThinksWith snapshot={snapshot} />
      <DelegationSettings snapshot={snapshot} />
      {snapshot.reminders.length > 0 && <Reminders reminders={snapshot.reminders} />}
      {snapshot.memory.items.length > 0 && <MemoryNotes memory={snapshot.memory} />}
    </div>
  );
}

function rhythm(repeat: BotReminder['repeat']): string {
  if (repeat === undefined) return '';
  if (typeof repeat === 'number') return `, every ${String(repeat)} minutes`;
  return { daily: ', every day', weekdays: ', on weekdays', weekly: ', every week' }[repeat];
}

function dueText({ at, repeat }: BotReminder): string {
  return (at <= Date.now() ? 'Due now' : comingTime(at)) + rhythm(repeat);
}

/** What it will come back to you about. You ask it for these in the chat. */
function Reminders({ reminders }: { reminders: BotReminder[] }) {
  return (
    <SettingsGroup title="Reminders">
      <ul>
        {reminders.map((reminder) => (
          <li key={reminder.id} className="flex items-start gap-2 py-1 pl-3 pr-1.5">
            <span className="min-w-0 flex-1 py-1">
              <span className="block break-words text-body text-primary">{reminder.text}</span>
              <span className="text-caption tabular-nums text-muted">{dueText(reminder)}</span>
            </span>
            <Button
              variant="ghost"
              size="sm"
              icon={X}
              aria-label={`Remove: ${reminder.text}`}
              onClick={() => {
                void attempt(bot.cancelReminder(reminder.id));
              }}
            />
          </li>
        ))}
      </ul>
    </SettingsGroup>
  );
}

/** What the bot wrote down about you, folded until you want it. Each is yours to correct or take back. */
function MemoryNotes({ memory }: { memory: BotSnapshot['memory'] }) {
  const [open, setOpen] = useState(false);
  const save = (items: { id: string; text: string }[]) =>
    attempt(
      bot.updateMemory({
        expectedRevision: memory.revision,
        items: items.map(({ id, text }) => ({ id, text })),
      }),
    );
  return (
    // It is the last thing in the tab, so once open its notes come up from below the edge.
    <div
      onTransitionEnd={({ currentTarget, propertyName }) => {
        if (open && propertyName === 'grid-template-rows')
          currentTarget.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }}
    >
      <SettingsGroup>
        <Row
          icon={<Brain />}
          label="Remembers"
          meta={memory.items.length}
          trailing={<FoldChevron open={open} />}
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
          }}
        />
        <Collapse open={open}>
          <ul className="flex flex-col pt-1">
            {memory.items.map((note) => (
              <MemoryNote
                key={note.id}
                text={note.text}
                onSave={(text) => {
                  void save(
                    memory.items.map((one) => (one.id === note.id ? { ...one, text } : one)),
                  );
                }}
                onForget={() => {
                  void save(memory.items.filter(({ id }) => id !== note.id));
                }}
              />
            ))}
          </ul>
        </Collapse>
      </SettingsGroup>
    </div>
  );
}

function MemoryNote({
  text,
  onSave,
  onForget,
}: {
  text: string;
  onSave: (text: string) => void;
  onForget: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const settle = () => {
    const next = draft?.trim();
    if (next && next !== text) onSave(next);
    setDraft(null);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      settle();
    }
    if (event.key === 'Escape') {
      // Only the edit ends, not the panel around it.
      event.stopPropagation();
      setDraft(null);
    }
  };
  return (
    <li className="group flex items-start gap-1 rounded-md pl-9 pr-1.5 transition-colors duration-quick focus-within:bg-elevated hover:bg-elevated">
      {draft === null ? (
        <button
          type="button"
          title="Change it"
          onClick={() => {
            setDraft(text);
          }}
          className="min-w-0 flex-1 cursor-text break-words py-2 text-left text-body text-secondary outline-none group-focus-within:text-primary group-hover:text-primary"
        >
          {text}
        </button>
      ) : (
        <textarea
          autoFocus
          value={draft}
          rows={1}
          maxLength={BOT_MEMORY_ITEM_LIMIT}
          aria-label="What it remembers"
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onBlur={settle}
          onKeyDown={onKeyDown}
          className="field-sizing-content min-w-0 flex-1 resize-none bg-transparent py-2 text-body text-primary focus-visible:outline-none"
        />
      )}
      <Button
        variant="ghost"
        size="sm"
        icon={X}
        aria-label={`Forget: ${text}`}
        onClick={onForget}
        className="mt-1"
      />
    </li>
  );
}
