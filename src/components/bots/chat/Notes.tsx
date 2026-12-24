import { useState, type KeyboardEvent } from 'react';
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
          className="flex w-full items-center gap-3 rounded-xl p-3 text-left focus-visible:-outline-offset-2"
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
  return (
    <Dialog size="content" onClose={onClose} className="relative">
      <div className="-m-6 flex min-h-96 flex-col overflow-y-auto px-14 pb-14 pt-12">
        <BotAvatar look={lookOf(snapshot)} mood="idle" size={64} badge={false} />
        <DialogTitle large className="mt-4">
          What I know about you
        </DialogTitle>
        <p className="mb-6 mt-1 text-body text-muted">
          {nameOf(snapshot)} · {countOf(items.length)}
        </p>
        <Line onSave={(text) => save([...items, { text }])} />
        {groupByDay(items).map(({ day, entries }) => (
          <section key={day} aria-label={day} className="mt-6">
            <h3 className="pb-1 text-label text-muted">{day}</h3>
            <ul>
              {entries.map(({ id, text }) => (
                <li key={id}>
                  <Line
                    text={text}
                    onSave={(next) =>
                      save(items.map((one) => (one.id === id ? { id, text: next } : one)))
                    }
                    onForget={() => {
                      void save(items.filter((one) => one.id !== id));
                    }}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {/* Button sets its own `relative`, so the wrapper does the positioning. */}
      <div className="absolute right-3 top-3">
        <Button variant="ghost" size="sm" icon={X} aria-label="Close" onClick={onClose} />
      </div>
    </Dialog>
  );
}

/** A line you write in by pressing it. Without a text yet, it adds one. */
function Line({
  text = '',
  onSave,
  onForget,
}: {
  text?: string;
  /** Says whether it was saved. */
  onSave: (text: string) => Promise<boolean>;
  onForget?: () => void;
}) {
  /** What you are writing, and what was there when you began: the bot may change it meanwhile. */
  const [edit, setEdit] = useState<{ from: string; text: string } | null>(null);
  const settle = async () => {
    setEdit(null);
    const next = edit?.text.trim();
    if (edit && next && next !== edit.from && !(await onSave(next))) setEdit(edit);
  };
  // Only the edit ends, not the page around it.
  useEscapeLayer(edit !== null, () => {
    setEdit(null);
  });
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void settle();
    }
  };
  return (
    <div className="group -mx-3 flex gap-3 rounded-md px-3 py-1.5 text-prose transition-colors duration-quick focus-within:bg-elevated hover:bg-elevated">
      <span className="flex h-6 w-4 shrink-0 items-center justify-center" aria-hidden="true">
        {text ? (
          <span className="size-1 rounded-full bg-muted" />
        ) : (
          <Plus className="size-icon-md text-muted" />
        )}
      </span>
      {edit === null ? (
        <button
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
        <textarea
          autoFocus
          value={edit.text}
          rows={1}
          maxLength={BOT_MEMORY_ITEM_LIMIT}
          aria-label="Note"
          onChange={(event) => {
            setEdit({ ...edit, text: event.target.value });
          }}
          onBlur={() => void settle()}
          onKeyDown={onKeyDown}
          className="field-sizing-content min-w-0 flex-1 resize-none bg-transparent text-primary focus-visible:outline-none"
        />
      )}
      {onForget && (
        <span
          className="flex h-6 items-center opacity-0 transition-opacity duration-quick focus-within:opacity-100 group-hover:opacity-100"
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
