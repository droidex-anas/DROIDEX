import type { ReactNode } from 'react';
import type { IconComponent } from '@droidex/icons';
import { FileMark } from '../files/FileMark';
import { Tooltip } from '../ui/Tooltip';
import { ChipRemoveButton } from './ChipRemoveButton';
import { CHIP_SURFACE } from './chipSurface';

/**
 * The card every attachment wears, in the composer and above a sent message: a
 * preview on top and the file's mark and name below, with an optional status
 * line. Opening is a real button; the remove badge and the status sit beside it,
 * not inside it, so each is announced on its own.
 */
export function AttachmentCard({
  name,
  iconName = name,
  icon: Icon,
  count,
  preview,
  title,
  status,
  removeTitle = 'Remove file',
  onOpen,
  onRemove,
}: {
  name: string;
  // The file name the footer mark is chosen from, when `name` is a label.
  iconName?: string;
  // For what is no file: its icon, instead of one chosen from a name.
  icon?: IconComponent;
  /** How many things the card stands for, when more than one. */
  count?: number;
  preview: ReactNode;
  title: string;
  status?: ReactNode;
  removeTitle?: string;
  onOpen?: () => void;
  onRemove?: () => void;
}) {
  const face = (
    <>
      <span className="relative flex h-24 items-center justify-center overflow-hidden bg-text/5">
        {preview}
      </span>
      <span className="flex h-8 min-w-0 items-center gap-1.5 px-2.5">
        {Icon ? (
          <Icon className="size-icon-md shrink-0 text-muted" />
        ) : (
          <FileMark name={iconName} className="size-icon-md" />
        )}
        <span className="truncate text-label text-primary">{name}</span>
        {count !== undefined && (
          <span className="ml-auto shrink-0 text-caption tabular-nums text-muted">{count}</span>
        )}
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
