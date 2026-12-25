import type { ReactNode } from 'react';
import { FileMark } from '../files/FileMark';
import { useAttachmentDisplayName } from './useAttachmentDisplayName';
import { attachmentDisplayName } from '../../lib/fileKind';
import type { IconComponent } from '@droidex/icons';

/** One thing a waiting prompt carries, on a single line inside its row. */
export function RowChip({
  icon: Icon,
  mark,
  children,
}: {
  icon?: IconComponent | undefined;
  /** Stands in place of `icon`. */
  mark?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span className="inline-flex min-w-0 max-w-60 items-center gap-1 rounded-md bg-active px-1.5 py-0.5 text-caption tabular-nums text-secondary">
      {mark ?? (Icon && <Icon className="size-icon-sm shrink-0 text-muted" />)}
      <span className="truncate">{children}</span>
    </span>
  );
}

/** A file by name, under the mark its composer card wears. */
export function FileRowChip({ name, iconName = name }: { name: string; iconName?: string }) {
  return <RowChip mark={<FileMark name={iconName} className="size-icon-sm" />}>{name}</RowChip>;
}

export function AttachedFileRowChip({ path }: { path: string }) {
  return (
    <FileRowChip name={useAttachmentDisplayName(path)} iconName={attachmentDisplayName(path)} />
  );
}
