import { useEffect, useState, type KeyboardEvent } from 'react';
import { Brain, Folder, Notebook, X } from '@droidex/icons';
import { BOT_MEMORY_ITEM_LIMIT, type BotReminder, type BotSnapshot } from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import { compactPath, pathFileName } from '../../../lib/pathDisplay';
import { Button } from '../../ui/Button';
import { Row } from '../../ui/Row';
import { useEscapeLayer } from '../../ui/useEscapeLayer';
import { BotGlyph } from '../BotGlyph';
import { lookOf, nameOf } from '../botView';
import { OpensMark } from '../kit/BotCard';
import { AccentPicker } from './AccentPicker';
import { attempt, saveDelegation } from './act';
import { openDialog } from './botUi';
import { comingTime } from './chatTime';
import { DelegationSettings } from './DelegationSettings';
import { FoldedList, SettingsGroup } from './SettingsGroup';
import { ThinksWith } from './ThinksWith';

/** How the bot works for you: who it is, what it thinks with, and what it may use. */
export function CustomizeTab({ snapshot }: { snapshot: BotSnapshot }) {
  const folders = snapshot.delegation.workspaces;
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
      <SettingsGroup>
        {folders.length > 0 && <Folders folders={folders} name={nameOf(snapshot)} />}
        {snapshot.memory.items.length > 0 && <MemoryNotes memory={snapshot.memory} />}
      </SettingsGroup>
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

/** Where it has worked. The list grows by itself, so all there is to do here is take one back. */
function Folders({ folders, name }: { folders: string[]; name: string }) {
  return (
    <FoldedList
      icon={<Folder />}
      label="Folders"
      count={folders.length}
      note={`Where ${name} works. Remove one and it stays out until you ask for it there.`}
    >
      {folders.map((folder) => (
        <li key={folder} className="flex items-center gap-1 pl-9 pr-1.5" title={folder}>
          <span className="min-w-0 flex-1 py-1.5">
            <span className="block truncate text-body text-primary">{pathFileName(folder)}</span>
            <span className="block truncate text-caption text-muted">{compactPath(folder)}</span>
          </span>
          <Button
            variant="ghost"
            size="sm"
            icon={X}
            aria-label={`Remove: ${folder}`}
            onClick={() => {
              void attempt(saveDelegation({ workspaces: folders.filter((one) => one !== folder) }));
            }}
          />
        </li>
      ))}
    </FoldedList>
  );
}

/** What the bot wrote down about you. Each is yours to correct or take back. */
function MemoryNotes({ memory }: { memory: BotSnapshot['memory'] }) {
  const save = (items: { id: string; text: string }[]) =>
    attempt(
      bot.updateMemory({
        expectedRevision: memory.revision,
        items: items.map(({ id, text }) => ({ id, text })),
      }),
    );
  return (
    <FoldedList icon={<Brain />} label="Remembers" count={memory.items.length}>
      {memory.items.map((note) => (
        <MemoryNote
          key={note.id}
          text={note.text}
          onSave={(text) => {
            void save(memory.items.map((one) => (one.id === note.id ? { ...one, text } : one)));
          }}
          onForget={() => {
            void save(memory.items.filter(({ id }) => id !== note.id));
          }}
        />
      ))}
    </FoldedList>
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
  // Only the edit ends, not the panel around it.
  useEscapeLayer(draft !== null, () => {
    setDraft(null);
  });
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      settle();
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
