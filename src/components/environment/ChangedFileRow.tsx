import { memo } from 'react';
import { displayPath } from '../../lib/pathDisplay';
import type { DiffFile } from '../../types/vcs';
import { FileTypeIcon } from '../FileTypeIcon';
import { Row } from '../ui/Row';

export function LineCounts({ file }: { file: DiffFile }) {
  return (
    <span className="shrink-0 text-caption tabular-nums">
      {file.additions > 0 && <span style={{ color: 'var(--diff-add-fg)' }}>+{file.additions}</span>}{' '}
      {file.deletions > 0 && <span style={{ color: 'var(--diff-del-fg)' }}>−{file.deletions}</span>}
    </span>
  );
}

// One changed file: its folder and name, and what was added and removed.
export const ChangedFileRow = memo(function ChangedFileRow({
  file,
  cwd,
  selected = false,
  onSelect,
}: {
  file: DiffFile;
  cwd?: string;
  selected?: boolean;
  onSelect: (path: string) => void;
}) {
  const display = displayPath(file.path, cwd);
  const slash = display.lastIndexOf('/');
  const dir = slash >= 0 ? display.slice(0, slash + 1) : '';
  const name = slash >= 0 ? display.slice(slash + 1) : display;
  return (
    <Row
      onClick={() => {
        onSelect(file.path);
      }}
      active={selected}
      title={file.path}
      icon={<FileTypeIcon filename={file.path} className="size-icon-sm" />}
      label={
        <>
          {dir && <span className="text-muted">{dir}</span>}
          <span className="text-primary">{name}</span>
        </>
      }
      trailing={<LineCounts file={file} />}
    />
  );
});
