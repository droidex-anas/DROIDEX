import { useEffect, useState } from 'react';
import {
  Code,
  FileDiff,
  FileText,
  Files,
  Palette,
  Table,
  type IconComponent,
} from '@droidex/icons';
import type { BotFileRef, BotFileRow } from '@droidex/protocol';
import { bot, useBot } from '../../../features/bot/bot';
import { toast } from '../../../lib/toast';
import { openWorkspaceFile } from '../../../lib/workspaceFileActions';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { cn } from '../../ui/cn';
import { readBotStatus, useBotStatus } from '../botStatus';
import { OpensMark } from '../kit/BotCard';
import { attempt, run, whyNot } from './act';
import { openFromLibrary } from './openFromLibrary';
import { formatTime, groupByDay } from './chatTime';

const FILE_ICON: Record<BotFileRow['type'], IconComponent> = {
  doc: FileText,
  table: Table,
  image: Palette,
  design: Palette,
  file: Code,
  change: FileDiff,
};

export const fileKey = (ref: BotFileRef) =>
  ref.kind === 'library' ? `${ref.artifactId}@${String(ref.version)}` : ref.outputId;

export async function openFile(ref: BotFileRef): Promise<void> {
  const file = await attempt(bot.openFile(ref));
  if (!file) return;
  if (file.availability !== 'available') {
    toast.error(
      file.availability === 'missing'
        ? 'That file is gone.'
        : `That file is in a folder ${readBotStatus().name} may no longer use.`,
    );
    return;
  }
  try {
    let { changedSince } = file;
    if (file.ref.kind === 'library') {
      if ((await openFromLibrary(file.ref.artifactId)) !== file.ref.version) changedSince = true;
    } else if (file.root && file.path) {
      await openWorkspaceFile(file.root, file.path);
    }
    if (changedSince) toast.info(`This file has changed since ${readBotStatus().name} made it.`);
  } catch (error) {
    toast.error(whyNot(error));
  }
}

function useFiles() {
  const [failure, setFailure] = useState<string | null>(null);
  const load = () => {
    setFailure(null);
    void run(bot.listFiles()).then((done) => {
      if (!done.ok) setFailure(done.message);
    });
  };
  useEffect(load, []);
  const files = useBot((state) => state.files);
  const loaded = useBot((state) => state.filesLoaded);
  return { files, loaded, failure, load };
}

/** What the bot made for you, newest first by day. */
export function FilesTab() {
  const { name } = useBotStatus();
  const { files, loaded, failure, load } = useFiles();
  const jobs = useBot((state) => state.snapshot?.activity);
  if (!loaded && !failure) return null;
  if (files.length === 0) {
    return (
      <EmptyState
        icon={Files}
        title={failure ? 'Couldn’t load the files' : 'No files yet'}
        description={failure ?? `Plans and notes ${name} makes for you land here.`}
      >
        {failure && <Button onClick={load}>Try again</Button>}
      </EmptyState>
    );
  }
  const days = groupByDay(files.map((file) => ({ file, at: file.createdAt })));
  return (
    <div className="flex flex-col">
      {days.map(({ day, entries }) => (
        <section key={day} aria-label={day}>
          <h3 className="px-3 pb-1 pt-3 text-label text-muted">{day}</h3>
          {entries.map(({ file }) => (
            <FileRow
              key={fileKey(file.ref)}
              file={file}
              madeFor={jobs?.find(({ commitmentId }) => commitmentId === file.commitmentId)?.title}
            />
          ))}
        </section>
      ))}
    </div>
  );
}

const GONE = { missing: 'Gone', revoked: 'Folder turned off' };

/** One file; pressing it opens it where files of its kind open. */
export function FileRow({ file, madeFor }: { file: BotFileRow; madeFor?: string }) {
  const { title, availability, createdAt, ref, type } = file;
  const Icon = FILE_ICON[type];
  const here = availability === 'available';
  return (
    <button
      type="button"
      disabled={!here}
      title={title}
      onClick={() => {
        void openFile(ref);
      }}
      className="group flex w-full items-center gap-3 rounded-md px-3 py-2 text-left transition-colors duration-quick ease-out enabled:hover:bg-elevated"
    >
      <span className="flex size-control-md shrink-0 items-center justify-center rounded-lg bg-elevated text-secondary transition-colors duration-quick ease-out group-enabled:group-hover:bg-active">
        <Icon className="size-icon-md" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            'line-clamp-2 break-words text-body-strong',
            here ? 'text-primary' : 'text-muted',
          )}
        >
          {title}
        </span>
        <span className="block truncate text-caption text-muted">
          {[here ? formatTime(createdAt) : GONE[availability], madeFor].filter(Boolean).join(' · ')}
        </span>
      </span>
      {here && <OpensMark />}
    </button>
  );
}
