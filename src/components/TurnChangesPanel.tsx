import { useState } from 'react';

import type { FileChange } from '../lib/diff';
import { displayPath } from '../lib/pathDisplay';
import { CardHeader } from './transcript/CardHeader';
import { Expand } from './transcript/primitives';
import { Card } from './ui/Card';

export interface TurnChangesItem {
  type: 'turnChanges';
  key: string;
  tailEventId: string;
  files: FileChange[];
}

function ChangeCount({ added, removed }: { added: number; removed: number }) {
  if (added === 0 && removed === 0) return null;
  return (
    <span className="shrink-0 text-caption tabular-nums">
      {added > 0 && <span style={{ color: 'var(--diff-add-fg)' }}>+{added}</span>}
      {added > 0 && removed > 0 && ' '}
      {removed > 0 && <span style={{ color: 'var(--diff-del-fg)' }}>−{removed}</span>}
    </span>
  );
}

export default function TurnChangesPanel({
  item,
  cwd,
  onOpenFile,
}: {
  item: TurnChangesItem;
  cwd?: string;
  onOpenFile?: (path: string, change?: FileChange) => void;
}) {
  const [open, setOpen] = useState(true);
  const { files } = item;
  // The header totals are read off the captured diffs here, in the mounted
  // panel, rather than at projection time.
  const added = files.reduce((sum, file) => sum + file.added, 0);
  const removed = files.reduce((sum, file) => sum + file.removed, 0);
  return (
    <Card elevation="flat">
      <CardHeader
        open={open}
        onToggle={() => {
          setOpen((current) => !current);
        }}
        title="Changes"
        quiet
        meta={
          <>
            <span>
              {files.length} {files.length === 1 ? 'file' : 'files'}
            </span>
            <ChangeCount added={added} removed={removed} />
          </>
        }
      />
      <Expand open={open}>
        <div className="pt-1">
          {files.map((file) => {
            const display = displayPath(file.path, cwd);
            return (
              <button
                key={file.path}
                onClick={() => onOpenFile?.(file.path, file)}
                disabled={!onOpenFile}
                title={file.path}
                className="flex w-full items-center gap-3 px-3 py-1.5 text-left transition-colors enabled:hover:bg-elevated/40 disabled:cursor-default"
              >
                <span className="min-w-0 flex-1 truncate text-body text-secondary">{display}</span>
                <ChangeCount added={file.added} removed={file.removed} />
              </button>
            );
          })}
        </div>
      </Expand>
    </Card>
  );
}
