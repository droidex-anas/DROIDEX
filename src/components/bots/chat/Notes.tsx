import { useState } from 'react';
import { X } from '@droidex/icons';
import { BOT_MEMORY_ITEM_LIMIT, type BotLook, type BotSnapshot } from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Dialog, DialogTitle } from '../../ui/Dialog';
import { BotAvatar } from '../BotAvatar';
import { lookOf, nameOf } from '../botView';
import { OpensMark } from '../kit/BotCard';
import { attempt } from './act';
import { groupByDay } from './chatTime';
import { NoteLine } from './NoteLine';
import { SettingsGroup } from './SettingsGroup';

const countOf = (notes: number) => `${String(notes)} ${notes === 1 ? 'note' : 'notes'}`;

interface NotesProps {
  /** Whose notes they are. */
  name: string;
  look: BotLook;
  /** Heads the page. */
  title: string;
  notes: readonly { id: string; text: string; at: number; where?: string }[];
  /** The most characters one holds. */
  limit: number;
  /** Rewords one, or without an id adds one. Says whether it was saved. */
  onSave: (text: string, id?: string) => Promise<boolean>;
  onForget: (id: string) => void;
}

/** What the bot wrote down about you. */
export function BotNotes({ snapshot }: { snapshot: BotSnapshot }) {
  const { items, revision } = snapshot.memory;
  const save = async (next: { id?: string; text: string }[]) => {
    const command = bot.updateMemory({
      expectedRevision: revision,
      items: next.map(({ id, text }) => ({ id, text })),
    });
    return (await attempt(command)) !== null;
  };
  return (
    <Notes
      name={nameOf(snapshot)}
      look={lookOf(snapshot)}
      title="What I know about you"
      notes={items}
      limit={BOT_MEMORY_ITEM_LIMIT}
      onSave={(text, id) =>
        save(id ? items.map((one) => (one.id === id ? { id, text } : one)) : [...items, { text }])
      }
      onForget={(id) => {
        void save(items.filter((one) => one.id !== id));
      }}
    />
  );
}

/** What someone wrote down: the last of it here, and all of it on its own page. */
export function Notes(props: NotesProps) {
  const { notes } = props;
  const [open, setOpen] = useState(false);
  const last = [...notes].sort((a, b) => b.at - a.at).at(0);
  if (notes.length === 0 && !open) return null;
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
            <span className="mt-1 block text-caption text-secondary">{countOf(notes.length)}</span>
          </span>
          <OpensMark />
        </button>
      </Card>
      {open && (
        <NotesPage
          {...props}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </SettingsGroup>
  );
}

/** The page itself. Each note is yours to correct or take back, and you can add your own. */
function NotesPage({
  name,
  look,
  title,
  notes,
  limit,
  onSave,
  onForget,
  onClose,
}: NotesProps & { onClose: () => void }) {
  // A line saves as you leave it, which it cannot once it is gone with the page.
  const close = () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    onClose();
  };
  return (
    <Dialog size="content" onClose={close} className="relative">
      <div className="-m-6 flex min-h-96 flex-col overflow-y-auto px-14 pb-14 pt-12 text-prose">
        <BotAvatar look={look} mood="idle" size={64} badge={false} />
        <DialogTitle className="mt-4">{title}</DialogTitle>
        <p className="mb-6 mt-1 text-body text-muted">
          {name} · {countOf(notes.length)}
        </p>
        <NoteLine name={name} limit={limit} onSave={onSave} />
        {/* All in one row of siblings: a note that was changed moves to today, and what you
            are writing in it has to come along. */}
        {groupByDay(notes).flatMap(({ day, entries }) => [
          <h3 key={day} className="mt-6 pb-1 text-label text-muted">
            {day}
          </h3>,
          ...entries.map(({ id, text, where }) => (
            <NoteLine
              key={id}
              name={name}
              limit={limit}
              text={text}
              where={where}
              onSave={(next) => onSave(next, id)}
              onForget={() => {
                onForget(id);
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
