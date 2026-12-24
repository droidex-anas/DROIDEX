import type { ReactNode } from 'react';
import { FILE_KIND_ICON } from '../files/fileKindIcon';
import { useAttachmentDisplayName } from './useAttachmentDisplayName';
import { attachmentDisplayName, fileKindInfo } from '../../lib/fileKind';
import type { IconComponent } from '@droidex/icons';

/** One thing a waiting prompt carries, on a single line inside its row. */
export function RowChip({
  icon: Icon,
  iconClassName = '',
  children,
}: {
  icon?: IconComponent | undefined;
  iconClassName?: string;
  children: ReactNode;
}) {
  return (
    <span className="inline-flex min-w-0 max-w-60 items-center gap-1 rounded-md bg-active px-1.5 py-0.5 text-caption tabular-nums text-secondary">
      {Icon && <Icon className={`size-icon-sm shrink-0 ${iconClassName || 'text-muted'}`} />}
      <span className="truncate">{children}</span>
    </span>
  );
}

/** A file by name, under the icon its composer card wears. */
export function FileRowChip({ name, iconName = name }: { name: string; iconName?: string }) {
  const { kind } = fileKindInfo(iconName);
  return (
    <RowChip icon={FILE_KIND_ICON[kind]} iconClassName={kind === 'pdf' ? 'text-danger' : undefined}>
      {name}
    </RowChip>
  );
}

export function AttachedFileRowChip({ path }: { path: string }) {
  return (
    <FileRowChip name={useAttachmentDisplayName(path)} iconName={attachmentDisplayName(path)} />
  );
}
