import { useState } from 'react';
import { File } from '@droidex/icons';
import { attachmentDisplayName } from '../../lib/fileKind';
import { pdfThumbSrc } from '../../lib/localImage';
import { FileTypeIcon } from '../FileTypeIcon';
import { ChipRemoveButton } from './ChipRemoveButton';
import { useAttachmentDisplayName } from './useAttachmentDisplayName';

/**
 * An attached file as a card: a preview on top (a PDF's first page, otherwise
 * its type icon) and the file's icon and name below. The same card sits in the
 * composer, with a remove badge, and above the sent message, where it can open
 * the file in Review.
 */
export function FileCard({
  path,
  name,
  workspaceRoot,
  onRemove,
  onOpen,
}: {
  path: string;
  name?: string;
  workspaceRoot?: string | null;
  onRemove?: () => void;
  onOpen?: () => void;
}) {
  const displayName = useAttachmentDisplayName(path, name);
  const thumb = pdfThumbSrc(path, workspaceRoot);
  // Keyed by src so a card handed another file gets a fresh try.
  const [failedThumb, setFailedThumb] = useState<string | null>(null);
  const preview = thumb !== null && thumb !== failedThumb ? thumb : null;
  // A span with button semantics, so the remove badge (a button) can nest in it.
  return (
    <span
      {...(onOpen
        ? {
            role: 'button',
            tabIndex: 0,
            onClick: onOpen,
            onKeyDown: (event: React.KeyboardEvent) => {
              if (event.target !== event.currentTarget) return;
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              onOpen();
            },
          }
        : {})}
      className={`group relative block w-36 shrink-0 text-left ${onOpen ? 'cursor-pointer' : ''}`}
      title={onOpen ? `Open ${displayName} in Review` : displayName}
    >
      <span
        className={`flex flex-col overflow-hidden rounded-xl bg-surface shadow-sm ${
          onOpen ? 'transition-opacity group-hover:opacity-90' : ''
        }`}
      >
        <span className="relative flex h-20 items-center justify-center bg-text/5">
          {preview ? (
            // The page peeks up from the footer, cut off below its top.
            <span className="absolute inset-x-3 bottom-0 top-2.5 overflow-hidden rounded-t-sm shadow-sm">
              <img
                src={preview}
                alt=""
                draggable={false}
                className="h-full w-full object-cover object-top"
                onError={() => {
                  setFailedThumb(preview);
                }}
              />
            </span>
          ) : (
            <File className="size-icon-lg text-muted" />
          )}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 px-2.5 py-2">
          <FileTypeIcon filename={attachmentDisplayName(path)} className="size-icon-sm" />
          <span className="truncate text-label text-primary">{displayName}</span>
        </span>
      </span>
      {onRemove && <ChipRemoveButton title="Remove file" onRemove={onRemove} />}
    </span>
  );
}
