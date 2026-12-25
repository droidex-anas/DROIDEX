import { useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { Plus, X } from '@droidex/icons';
import { BOT_MEMORY_ITEM_LIMIT, type BotSnapshot } from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Dialog, DialogTitle } from '../../ui/Dialog';
import { useEscapeLayer } from '../../ui/useEscapeLayer';
import { BotAvatar } from '../BotAvatar';
import { lookOf, nameOf } from '../botView';
import { OpensMark } from '../kit/BotCard';
import { attempt } from './act';
import { groupByDay } from './chatTime';
import { SettingsGroup } from './SettingsGroup';

const countOf = (notes: number) => `${String(notes)} ${notes === 1 ? 'note' : 'notes'}`;

/** What the bot wrote down about you: the last of it here, and all of it on its own page. */
export function Notes({ snapshot }: { snapshot: BotSnapshot }) {
  const { items } = snapshot.memory;
  const [open, setOpen] = useState(false);
  const last = [...items].sort((a, b) => b.at - a.at).at(0);
  if (items.length === 0 && !open) return null;
  return (
    <SettingsGroup title="Remembers">
      <Card className="mt-1 transition-colors duration-quick hover:bg-raised-hover">
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => {
            setOpen(true);
          }}
          className="flex w-full items-center gap-3 rounded-lg p-3 text-left focus-visible:-outline-offset-2"
        >
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 text-body text-primary">{last?.text}</span>
            <span className="mt-1 block text-caption text-secondary">{countOf(items.length)}</span>
          </span>
          <OpensMark />
        </button>
      </Card>
      {open && (
        <NotesPage
          snapshot={snapshot}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </SettingsGroup>
  );
}

/** The page itself. Each note is yours to correct or take back, and you can add your own. */
function NotesPage({ snapshot, onClose }: { snapshot: BotSnapshot; onClose: () => void }) {
  const { items, revision } = snapshot.memory;
  const save = async (next: { id?: string; text: string }[]) => {
    const command = bot.updateMemory({
      expectedRevision: revision,
      items: next.map(({ id, text }) => ({ id, text })),
    });
    return (await attempt(command)) !== null;
  };
  // A line saves as you leave it, which it cannot once it is gone with the page.
  const close = () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    onClose();
  };
  return (
    <Dialog size="content" onClose={close} className="relative">
      <div className="-m-6 flex min-h-96 flex-col overflow-y-auto px-14 pb-14 pt-12">
        <BotAvatar look={lookOf(snapshot)} mood="idle" size={64} badge={false} />
        <DialogTitle className="mt-4">What I know about you</DialogTitle>
        <p className="mb-6 mt-1 text-body text-muted">
          {nameOf(snapshot)} · {countOf(items.length)}
        </p>
        <Line name={nameOf(snapshot)} onSave={(text) => save([...items, { text }])} />
        {/* All in one row of siblings: a note the bot changes moves to today, and what you
            are writing in it has to come along. */}
        {groupByDay(items).flatMap(({ day, entries }) => [
          <h3 key={day} className="mt-6 pb-1 text-label text-muted">
            {day}
          </h3>,
          ...entries.map(({ id, text }) => (
            <Line
              key={id}
              name={nameOf(snapshot)}
              text={text}
              onSave={(next) =>
                save(items.map((one) => (one.id === id ? { id, text: next } : one)))
              }
              onForget={() => {
                void save(items.filter((one) => one.id !== id));
              }}
            />
          )),
        ])}
      </div>
      {/* Button sets its own `relative`, so the wrapper does the positioning. */}
      <div className="absolute right-3 top-3">
        <Button variant="ghost" size="sm" icon={X} aria-label="Close" onClick={close} />
      </div>
    </Dialog>
  );
}

/** A line you write in by pressing it. Without a text yet, it adds one. */
function Line({
  name,
  text = '',
  onSave,
  onForget,
}: {
  /** The bot's. */
  name: string;
  text?: string;
  /** Says whether it was saved. */
  onSave: (text: string) => Promise<boolean>;
  onForget?: () => void;
}) {
  /** What you are writing, and what was there when you began: the bot may change it meanwhile. */
  const [edit, setEdit] = useState<{ from: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const line = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const next = edit?.text.trim();
  const written = next !== undefined && next !== '' && next !== edit?.from;
  /** The bot's own change came in while you wrote, and only you can say which one stays. */
  const crossed = written && !saving && text !== edit?.from;

  const close = () => {
    const writing = document.activeElement === field.current;
    flushSync(() => {
      setEdit(null);
    });
    if (writing) line.current?.focus();
  };
  const settle = async () => {
    if (saving) return;
    if (written) {
      setSaving(true);
      const saved = await onSave(next);
      setSaving(false);
      if (!saved) return;
    }
    close();
  };
  // Only the edit ends, not the page around it.
  useEscapeLayer(edit !== null, () => {
    if (!saving) close();
  });
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void settle();
    }
  };
  return (
    <div className="group -mx-3 flex gap-3 rounded-md px-3 py-1.5 text-prose transition-colors duration-quick focus-within:bg-elevated hover:bg-elevated">
      <span
        className="mt-1 flex size-icon-md shrink-0 items-center justify-center"
        aria-hidden="true"
      >
        {text ? (
          <span className="size-1 rounded-full bg-muted" />
        ) : (
          <Plus className="size-icon-md text-muted" />
        )}
      </span>
      {edit === null ? (
        <button
          ref={line}
          type="button"
          onClick={() => {
            setEdit({ from: text, text });
          }}
          className={
            text
              ? 'min-w-0 flex-1 cursor-text break-words text-left text-primary'
              : 'flex-1 cursor-text text-left text-muted'
          }
        >
          {text || 'Add a note'}
        </button>
      ) : (
        <div className="min-w-0 flex-1">
          <textarea
            ref={field}
            autoFocus
            value={edit.text}
            rows={1}
            maxLength={BOT_MEMORY_ITEM_LIMIT}
            readOnly={saving}
            aria-label="Note"
            onChange={(event) => {
              setEdit({ ...edit, text: event.target.value });
            }}
            onBlur={() => {
              if (!crossed) void settle();
            }}
            onKeyDown={onKeyDown}
            className="field-sizing-content block w-full resize-none bg-transparent text-primary focus-visible:outline-none"
          />
          {crossed && (
            <p role="status" className="mt-1 text-body text-secondary">
              {name} just changed this: “{text}”
              <br />
              Enter keeps yours, Escape keeps {name}’s.
            </p>
          )}
        </div>
      )}
      {onForget && (
        <span
          className="-my-0.5 flex opacity-0 transition-opacity duration-quick focus-within:opacity-100 group-hover:opacity-100"
          // Leaving a line you are writing in saves it, and two changes at once would collide.
          onMouseDown={(event) => {
            event.preventDefault();
          }}
        >
          <Button
            variant="ghost"
            size="sm"
            icon={X}
            aria-label={`Forget: ${text}`}
            onClick={onForget}
          />
        </span>
      )}
    </div>
  );
}
