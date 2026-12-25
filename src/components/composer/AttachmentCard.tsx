import type { ReactNode } from 'react';
import type { IconComponent } from '@droidex/icons';
import { fileKindInfo } from '../../lib/fileKind';
import { FILE_KIND_ICON } from '../files/fileKindIcon';
import { Tooltip } from '../ui/Tooltip';
import { ChipRemoveButton } from './ChipRemoveButton';
import { CHIP_SURFACE } from './chipSurface';

/**
 * The card every attachment wears, in the composer and above a sent message: a
 * preview on top and the file's icon and name below, with an optional status
 * line. Opening is a real button; the remove badge and the status sit beside it,
 * not inside it, so each is announced on its own.
 */
export function AttachmentCard({
  name,
  iconName = name,
  icon,
  preview,
  title,
  status,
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
  removeTitle?: string;
  onOpen?: () => void;
  onRemove?: () => void;
}) {
  const { kind } = fileKindInfo(iconName);
  const Icon = icon ?? FILE_KIND_ICON[kind];
  const face = (
    <>
      <span className="relative flex h-20 items-center justify-center overflow-hidden bg-text/5">
        {preview}
      </span>
      <span className="flex h-8 min-w-0 items-center gap-1.5 px-2.5">
        {/* Only a PDF keeps a colour, as it does in the file's own icon. */}
        <Icon
          className={`size-icon-sm shrink-0 ${kind === 'pdf' ? 'text-danger' : 'text-muted'}`}
        />
        <FileName name={name} />
      </span>
    </>
  );
  return (
    <Tooltip label={title}>
      <span className="group/chip relative block w-32 shrink-0 text-left">
        <span className={`flex flex-col overflow-hidden rounded-xl ${CHIP_SURFACE}`}>
          {onOpen ? (
            <button
              type="button"
              aria-label={title}
              onClick={onOpen}
              className="flex flex-col text-left"
            >
              {face}
            </button>
          ) : (
            face
          )}
          {status && <span className="px-2.5 pb-2">{status}</span>}
        </span>
        {onRemove && <ChipRemoveButton title={removeTitle} onRemove={onRemove} />}
      </span>
    </Tooltip>
  );
}

// A long name is cut before its extension, which says what the file is.
function FileName({ name }: { name: string }) {
  const extension = /\.[a-z0-9]{1,5}$/i.exec(name)?.[0] ?? '';
  return (
    <span className="flex min-w-0 text-label text-primary">
      <span className="truncate">{name.slice(0, name.length - extension.length)}</span>
      <span className="shrink-0">{extension}</span>
    </span>
  );
}
