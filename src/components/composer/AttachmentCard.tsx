import type { ReactNode } from 'react';
import { Tooltip } from '../ui/Tooltip';
import {
  Archive,
  Braces,
  File,
  FileText,
  type IconComponent,
  Picture,
  Table,
} from '@droidex/icons';
import { fileKindInfo, type FileKind } from '../../lib/fileKind';
import { ChipRemoveButton } from './ChipRemoveButton';

// A few family glyphs rather than FileTypeIcon: its language marks would load
// with the composer and push the first bundle over budget. Only a PDF keeps a
// colour, as it does in the file's own icon.
const KIND_ICON: Partial<Record<FileKind, IconComponent>> = {
  pdf: FileText,
  document: FileText,
  text: FileText,
  presentation: FileText,
  spreadsheet: Table,
  image: Picture,
  code: Braces,
  data: Braces,
  archive: Archive,
};

/**
 * The card every attachment wears, in the composer and above a sent message: a
 * preview on top and the file's icon and name below, with an optional status
 * line. Opening is a real button; the remove badge, any corner action and the
 * status sit beside it, not inside it, so each is announced on its own.
 */
export function AttachmentCard({
  name,
  iconName = name,
  icon,
  preview,
  title,
  status,
  corner,
  removeTitle = 'Remove file',
  onOpen,
  onRemove,
}: {
  name: string;
  // The file name the footer icon is chosen from, when `name` is a label.
  iconName?: string;
  // For what is no file: its icon, instead of one chosen from a name.
  icon?: IconComponent;
  preview: ReactNode;
  title: string;
  status?: ReactNode;
  corner?: ReactNode;
  removeTitle?: string;
  onOpen?: () => void;
  onRemove?: () => void;
}) {
  const kind = fileKindInfo(iconName).kind;
  const Icon = icon ?? KIND_ICON[kind] ?? File;
  const face = (
    <>
      <span className="relative flex h-20 items-center justify-center overflow-hidden bg-text/5">
        {preview}
      </span>
      <span className="flex min-w-0 items-center gap-1.5 px-2.5 pt-2">
        <Icon
          className={`size-icon-sm shrink-0 ${kind === 'pdf' ? 'text-danger' : 'text-muted'}`}
        />
        <span className="truncate text-label text-primary">{name}</span>
      </span>
    </>
  );
  return (
    <Tooltip label={title}>
      <span className="group relative block w-36 shrink-0 text-left">
        <span className="flex flex-col overflow-hidden rounded-xl bg-surface pb-2 shadow-sm">
          {onOpen ? (
            <button
              type="button"
              onClick={onOpen}
              className="flex flex-col text-left transition-opacity hover:opacity-90"
            >
              {face}
            </button>
          ) : (
            face
          )}
          {status && <span className="px-2.5 pt-0.5">{status}</span>}
        </span>
        {corner}
        {onRemove && <ChipRemoveButton title={removeTitle} onRemove={onRemove} />}
      </span>
    </Tooltip>
  );
}
