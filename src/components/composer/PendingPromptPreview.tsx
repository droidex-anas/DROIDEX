import { Fragment, useState, type ReactNode } from 'react';
import { ImageOff } from '@droidex/icons';
import { promptDisplayText } from '../../lib/composePrompt';
import { imageSrc, isImagePath, pathBaseName } from '../../lib/localImage';
import { FileChip } from './FileChip';
import { Tooltip } from '../ui/Tooltip';
import { queuedPromptPreview } from './queuedPromptPreview';

type AttachmentGroup =
  | { type: 'images'; paths: [string, ...string[]] }
  | { type: 'file'; path: string };

function attachmentGroups(paths: readonly string[]): AttachmentGroup[] {
  const groups: AttachmentGroup[] = [];
  for (const path of paths) {
    if (isImagePath(path)) {
      const last = groups.at(-1);
      if (last?.type === 'images') last.paths.push(path);
      else groups.push({ type: 'images', paths: [path] });
    } else {
      groups.push({ type: 'file', path });
    }
  }
  return groups;
}

export function PendingPromptPreview({
  text,
  files,
  skills,
  workspaceRoot,
  children,
}: {
  text: string;
  files: readonly string[];
  skills?: readonly string[];
  workspaceRoot?: string | null;
  children?: ReactNode;
}) {
  return (
    <span className="flex-1 min-w-0">
      <span className="line-clamp-2 block break-words text-body text-secondary">
        {queuedPromptPreview(promptDisplayText(text, skills)) || '(empty)'}
      </span>
      {attachmentGroups(files).map((group, index) => (
        <Fragment key={String(index)}>
          {group.type === 'images' ? (
            <PendingImages paths={group.paths} workspaceRoot={workspaceRoot} />
          ) : (
            <FileChip path={group.path} />
          )}
        </Fragment>
      ))}
      {children}
    </span>
  );
}

// Collapse consecutive images without moving them past intervening files.
function PendingImages({
  paths,
  workspaceRoot,
}: {
  paths: [string, ...string[]];
  workspaceRoot?: string | null;
}) {
  const [first] = paths;
  const src = imageSrc(first, workspaceRoot);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = failedSrc !== null && failedSrc === src;
  const label = paths.length === 1 ? pathBaseName(first) : `${String(paths.length)} images`;

  return (
    <Tooltip
      label={paths.map((path) => pathBaseName(path)).join('\n')}
      className="mt-1 align-middle"
    >
      <span className="relative block h-6 w-6">
        <span className="block h-full w-full overflow-hidden rounded-sm bg-bg/60 shadow-sm">
          {src === null || failed ? (
            <span className="flex h-full w-full items-center justify-center text-muted">
              <ImageOff className="h-3 w-3" />
            </span>
          ) : (
            <img
              src={src}
              alt={label}
              draggable={false}
              className="h-full w-full object-cover"
              onError={() => {
                setFailedSrc(src);
              }}
            />
          )}
        </span>
        {paths.length > 1 && (
          <span className="absolute -right-1 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-raised px-0.5 text-overline tabular-nums text-primary shadow-sm">
            {paths.length}
          </span>
        )}
      </span>
    </Tooltip>
  );
}
