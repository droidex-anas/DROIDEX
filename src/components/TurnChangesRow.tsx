import { ChevronRight } from '@droidex/icons';
import type { FileChange } from '../lib/diff';

export interface TurnChangesItem {
  type: 'turnChanges';
  key: string;
  tailEventId: string;
  files: FileChange[];
}

const countFormat = new Intl.NumberFormat();

// What a finished turn changed, as one quiet line under its reply:
// "11 files changed +7,992 −0 ›". The files themselves are one click away, in
// Review, so the transcript keeps reading as the conversation.
export default function TurnChangesRow({
  item,
  onOpenFile,
}: {
  item: TurnChangesItem;
  onOpenFile?: (path: string, change?: FileChange) => void;
}) {
  const { files } = item;
  // The totals are read off the captured diffs here, in the mounted row,
  // rather than at projection time.
  const added = files.reduce((sum, file) => sum + file.added, 0);
  const removed = files.reduce((sum, file) => sum + file.removed, 0);
  const first = files[0];
  return (
    <button
      type="button"
      disabled={!onOpenFile}
      onClick={() => onOpenFile?.(first.path, first)}
      title="Open in Review"
      className="group -ml-1.5 flex h-control-sm items-center gap-1.5 rounded-md px-1.5 text-body text-muted transition-colors enabled:hover:bg-elevated/60 enabled:hover:text-secondary disabled:cursor-default"
    >
      <span>
        {countFormat.format(files.length)} {files.length === 1 ? 'file' : 'files'} changed
      </span>
      <span className="tabular-nums" style={{ color: 'var(--diff-add-fg)' }}>
        +{countFormat.format(added)}
      </span>
      <span className="tabular-nums" style={{ color: 'var(--diff-del-fg)' }}>
        −{countFormat.format(removed)}
      </span>
      <ChevronRight className="size-icon-sm shrink-0 opacity-60 transition-opacity group-enabled:group-hover:opacity-100" />
    </button>
  );
}
