import { FileText, Files } from '@droidex/icons';
import { EmptyState } from '../../ui/EmptyState';
import { formatTime, groupByDay } from './chatTime';
import type { BotChatState } from './chatStore';
import { revealItem } from './revealItem';
import type { BotFile } from './types';

/** "release-notes-final" + ".md": the name gives way in the middle so the extension always shows. */
function splitName(name: string): [string, string] {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
}

/** What the bot made for you, newest first by day; a row takes you to the message it came in. */
export function FilesTab({ chat }: { chat: BotChatState }) {
  if (chat.files.length === 0) {
    return (
      <EmptyState
        icon={Files}
        title="No files yet"
        description={`Plans and notes ${chat.name} makes for you land here.`}
      />
    );
  }
  return (
    <div className="flex flex-col">
      {groupByDay(chat.files).map(({ day, entries }) => (
        <section key={day} aria-label={day}>
          <h3 className="px-3 pb-1 pt-3 text-label text-muted">{day}</h3>
          {entries.map((file) => (
            <FileRow key={file.id} file={file} />
          ))}
        </section>
      ))}
    </div>
  );
}

function FileRow({ file }: { file: BotFile }) {
  const [base, extension] = splitName(file.name);
  const { itemId } = file;
  return (
    <button
      type="button"
      disabled={!itemId}
      title={file.name}
      onClick={() => {
        if (itemId) revealItem(itemId);
      }}
      className="group flex w-full items-center gap-3 rounded-md px-3 py-2 text-left transition-colors duration-quick ease-out enabled:hover:bg-elevated"
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-elevated text-secondary transition-colors duration-quick ease-out group-enabled:group-hover:bg-active">
        <FileText className="size-icon-md" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex text-body-strong text-primary">
          <span className="truncate">{base}</span>
          <span className="shrink-0">{extension}</span>
        </span>
        <span className="block truncate text-caption text-muted">
          {file.meta} · {formatTime(file.at)}
        </span>
      </span>
    </button>
  );
}
