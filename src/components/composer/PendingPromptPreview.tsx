import { useState, type ReactNode } from 'react';
import { AlignLeft } from '@droidex/icons';
import { MissingPicture } from '../files/MissingPicture';
import { artifactFilename } from '../../features/library/artifactFilename';
import { promptDisplayText } from '../../lib/composePrompt';
import { pictureName } from '../../lib/fileKind';
import { imageSrc, isImagePath } from '../../lib/localImage';
import { quoteWords } from '../../lib/quoteWords';
import { lineCountLabel } from '../../lib/pastedText';
import { promptContents } from '../../lib/promptContents';
import { AttachedFileRowChip, FileRowChip, RowChip } from './RowChip';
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
  /** Chips for what else the prompt carries, on the line with its files. */
  children?: ReactNode;
}) {
  const { pastedTexts, artifacts } = promptContents(text);
  return (
    <span className="flex-1 min-w-0">
      {/* As tall as the controls beside it, so one line of text is level with them. */}
      <span className="flex min-h-control-sm items-center py-1">
        <span className="line-clamp-2 min-w-0 break-words text-body text-secondary">
          {queuedPromptPreview(promptDisplayText(text, skills)) || '(empty)'}
        </span>
      </span>
      <span className="mt-1 flex flex-wrap items-center gap-2 empty:hidden">
        {attachmentGroups(files).map((group, index) =>
          group.type === 'images' ? (
            <PendingImages key={index} paths={group.paths} workspaceRoot={workspaceRoot} />
          ) : (
            <AttachedFileRowChip key={index} path={group.path} />
          ),
        )}
        {artifacts.map((artifact) => (
          <FileRowChip
            key={artifact.id}
            name={artifact.title}
            iconName={artifactFilename({ ...artifact, ext: '' })}
          />
        ))}
        {pastedTexts.map((pasted, index) => (
          <RowChip key={index} icon={pasted.quoted ? undefined : AlignLeft}>
            {pasted.quoted ? quoteWords(pasted.text) : `Pasted · ${lineCountLabel(pasted.text)}`}
          </RowChip>
        ))}
        {children}
      </span>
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
  const label = paths.length === 1 ? 'Image' : `${String(paths.length)} images`;
  const names = paths.map(pictureName).filter((name) => name !== undefined);

  return (
    <Tooltip label={names.join('\n') || label}>
      <span className="relative block size-control-sm">
        <span className="block h-full w-full overflow-hidden rounded-md bg-bg/60 shadow-sm">
          {src === null || failed ? (
            <span className="flex h-full w-full items-center justify-center text-muted">
              <MissingPicture className="size-icon-md" />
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
          <span className="absolute -right-1 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-raised px-0.5 text-caption tabular-nums text-primary shadow-sm">
            {paths.length}
          </span>
        )}
      </span>
    </Tooltip>
  );
}
