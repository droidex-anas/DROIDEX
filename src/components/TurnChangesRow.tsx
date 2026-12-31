import { lazy, Suspense, useState } from 'react';
import { ChevronRight, File } from '@droidex/icons';
import type { FileChange } from '../lib/diff';
import { displayPath, pathFileName } from '../lib/pathDisplay';
import { Expand } from './transcript/primitives';
import { named } from '../lib/lazyNamed';

export interface TurnChangesItem {
  type: 'turnChanges';
  key: string;
  tailEventId: string;
  files: FileChange[];
}

// The brand icons are a large chunk; a row shows a plain glyph until they load.
const FileTypeIcon = lazy(named(() => import('./FileTypeIcon'), 'FileTypeIcon'));

const countFormat = new Intl.NumberFormat();

// The list opens on a few files and grows by as many per "Show more", so a big
// change never pushes the reply out of view.
const FILES_PER_STEP = 3;

function ChangeCount({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="flex shrink-0 gap-2 tabular-nums">
      <span style={{ color: 'var(--diff-add-fg)' }}>+{countFormat.format(added)}</span>
      <span style={{ color: 'var(--diff-del-fg)' }}>−{countFormat.format(removed)}</span>
    </span>
  );
}

// What a finished turn changed, as one quiet line under its reply:
// "11 files changed +7,992 −0 ›". It opens in place to list the files, each a
// way into Review, and "View changes" opens the whole set there.
export default function TurnChangesRow({
  item,
  cwd,
  onOpenFile,
}: {
  item: TurnChangesItem;
  cwd?: string;
  onOpenFile?: (path: string, change?: FileChange) => void;
}) {
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(FILES_PER_STEP);
  const { files } = item;
  // The totals are read off the captured diffs here, in the mounted row,
  // rather than at projection time.
  const added = files.reduce((sum, file) => sum + file.added, 0);
  const removed = files.reduce((sum, file) => sum + file.removed, 0);
  const first = files[0];
  return (
    <div className="group/changes">
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            setOpen((current) => !current);
          }}
          className="touch-target -ml-1.5 flex h-control-sm items-center gap-2 whitespace-nowrap rounded-md px-1.5 text-body text-muted transition-colors hover:bg-elevated/60 hover:text-secondary"
        >
          <span>
            {countFormat.format(files.length)} {files.length === 1 ? 'file' : 'files'} changed
          </span>
          <ChangeCount added={added} removed={removed} />
          <ChevronRight
            className={`size-icon-sm shrink-0 opacity-60 transition-transform duration-quick ${open ? 'rotate-90' : ''}`}
          />
        </button>
        {onOpenFile && (
          <button
            type="button"
            onClick={() => {
              onOpenFile(first.path, first);
            }}
            className={`touch-target flex h-control-sm items-center rounded-md px-1.5 text-label text-muted transition-opacity hover:bg-elevated/60 hover:text-primary focus-visible:opacity-100 group-hover/changes:opacity-100 ${open ? 'opacity-100' : 'can-hover:opacity-0'}`}
          >
            View changes
          </button>
        )}
      </div>
      <Expand open={open}>
        <ul className="mt-1 rounded-lg bg-surface py-1">
          {files.slice(0, shown).map((file) => {
            const name = pathFileName(file.path);
            const folder = displayPath(file.path, cwd).slice(0, -name.length).replace(/\/$/, '');
            return (
              <li key={file.path}>
                <button
                  type="button"
                  disabled={!onOpenFile}
                  onClick={() => onOpenFile?.(file.path, file)}
                  title={file.path}
                  className="flex w-full min-w-0 items-center gap-2.5 px-3 py-1.5 text-left text-label transition-colors enabled:hover:bg-elevated/50 disabled:cursor-default"
                >
                  <Suspense
                    fallback={<File className="size-icon-sm shrink-0 text-muted" aria-hidden />}
                  >
                    <FileTypeIcon filename={name} className="size-icon-sm shrink-0" />
                  </Suspense>
                  <span className="shrink-0 text-primary">{name}</span>
                  <span className="min-w-0 flex-1 truncate text-muted">{folder}</span>
                  <ChangeCount added={file.added} removed={file.removed} />
                </button>
              </li>
            );
          })}
          {files.length > shown && (
            <li>
              <button
                type="button"
                onClick={() => {
                  setShown((count) => count + FILES_PER_STEP);
                }}
                className="w-full px-3 py-1.5 text-left text-label text-muted transition-colors hover:bg-elevated/50 hover:text-secondary"
              >
                Show {Math.min(FILES_PER_STEP, files.length - shown)} more
              </button>
            </li>
          )}
        </ul>
      </Expand>
    </div>
  );
}
