import type { KeyboardEvent, ReactNode } from 'react';
import { Archive, Braces, File, FileText, type IconComponent, Picture, Table } from '@droidex/icons';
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
 * line. A span with button semantics, so the remove badge and any corner action
 * (both buttons) can nest in a card that also opens.
 */
export function AttachmentCard({
  name,
  iconName = name,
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
  preview: ReactNode;
  title: string;
  status?: ReactNode;
  corner?: ReactNode;
  removeTitle?: string;
  onOpen?: () => void;
  onRemove?: () => void;
}) {
  const kind = fileKindInfo(iconName).kind;
  const Icon = KIND_ICON[kind] ?? File;
  return (
    <span
      {...(onOpen
        ? {
            role: 'button',
            tabIndex: 0,
            onClick: onOpen,
            onKeyDown: (event: KeyboardEvent) => {
              if (event.target !== event.currentTarget) return;
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              onOpen();
            },
          }
        : {})}
      className={`group relative block w-36 shrink-0 text-left ${onOpen ? 'cursor-pointer' : ''}`}
      title={title}
    >
      <span
        className={`flex flex-col overflow-hidden rounded-xl bg-surface shadow-sm ${
          onOpen ? 'transition-opacity group-hover:opacity-90' : ''
        }`}
      >
        <span className="relative flex h-20 items-center justify-center overflow-hidden bg-text/5">
          {preview}
        </span>
        <span className="flex min-w-0 flex-col gap-0.5 px-2.5 py-2">
          <span className="flex min-w-0 items-center gap-1.5">
            <Icon
              className={`size-icon-sm shrink-0 ${kind === 'pdf' ? 'text-danger' : 'text-muted'}`}
            />
            <span className="truncate text-label text-primary">{name}</span>
          </span>
          {status}
        </span>
      </span>
      {corner}
      {onRemove && <ChipRemoveButton title={removeTitle} onRemove={onRemove} />}
    </span>
  );
}
