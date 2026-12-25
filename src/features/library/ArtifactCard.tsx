import { useState } from 'react';
import {
  ChatPlus,
  GitBranch,
  GitPullRequest,
  StickyNote,
  DesignCanvasFilled,
  Pin,
  PinOff,
  Trash,
} from '@droidex/icons';
import type { ArtifactRecord } from '@droidex/protocol';
import { ModelIcon } from '../../components/ModelIcon';
import { PROVIDER_MARKS } from '../providers/providerIdentity';
import { artifactByline } from './artifactByline';
import { FileMark } from '../../components/files/FileMark';
import { MissingPicture } from '../../components/files/MissingPicture';
import { SheetThumbnail } from '../../components/files/SheetThumbnail';
import { artifactFilename } from './artifactFilename';
import { LibraryFileThumb } from './LibraryFileThumb';
import { useCanvasCover } from '../canvas/canvasCovers';
import { Button } from '../../components/ui/Button';
import { Tooltip } from '../../components/ui/Tooltip';
import { cn } from '../../components/ui/cn';
import {
  ARTIFACT_KIND_META,
  cleanMarkdownExcerpt,
  formatRelativeTime,
  isWorkbook,
  listedKind,
  parseDelimitedTable,
} from './libraryFormat';

interface ArtifactCardProps {
  artifact: ArtifactRecord;
  objectUrl: string | null;
  projectTitle?: string;
  onOpen: (artifact: ArtifactRecord) => void;
  onTogglePin: (artifact: ArtifactRecord) => void;
  onAddToChat: (artifact: ArtifactRecord) => void;
  onDelete: (artifact: ArtifactRecord) => void;
}

export function ArtifactCard({
  artifact,
  objectUrl,
  projectTitle,
  onOpen,
  onTogglePin,
  onAddToChat,
  onDelete,
}: ArtifactCardProps) {
  const kindMeta = ARTIFACT_KIND_META[listedKind(artifact)];
  const KindIcon = kindMeta.icon;
  const { author, provider, context, details } = artifactByline(artifact, projectTitle);
  const time = formatRelativeTime(artifact.updatedAt);
  const [confirmDelete, setConfirmDelete] = useState(false);

  return (
    <article
      className={cn('group flex min-w-0 flex-col gap-1.5', artifact.archived && 'opacity-65')}
    >
      <div className="focus-frame relative aspect-tile w-full overflow-hidden rounded-xl bg-surface shadow-sm transition-shadow duration-200 ease-out group-hover:shadow-md">
        <button
          type="button"
          onClick={() => {
            onOpen(artifact);
          }}
          aria-label={`Open ${artifact.title}`}
          className="block size-full cursor-pointer text-left"
        >
          <ArtifactThumbnailStage artifact={artifact} objectUrl={objectUrl} />
        </button>

        {/* Quiet pinned indicator at rest */}
        {artifact.pinned && !confirmDelete && (
          <span
            className="pointer-events-none absolute left-2.5 top-2.5 inline-flex size-6 items-center justify-center rounded-full bg-raised text-accent shadow-sm group-hover:opacity-0"
            aria-label="Pinned"
          >
            <Pin className="size-3" aria-hidden="true" />
          </span>
        )}

        {!confirmDelete && (
          <div className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-raised p-1 opacity-0 shadow-sm transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100">
            <Tooltip label={artifact.pinned ? 'Unpin' : 'Pin to top'} placement="bottom">
              <Button
                variant="ghost"
                size="sm"
                shape="round"
                icon={artifact.pinned ? PinOff : Pin}
                aria-label={artifact.pinned ? `Unpin ${artifact.title}` : `Pin ${artifact.title}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onTogglePin(artifact);
                }}
              />
            </Tooltip>
            <Tooltip label="Add to chat" placement="bottom">
              <Button
                variant="ghost"
                size="sm"
                shape="round"
                icon={ChatPlus}
                aria-label={`Add ${artifact.title} to chat`}
                onClick={(event) => {
                  event.stopPropagation();
                  onAddToChat(artifact);
                }}
              />
            </Tooltip>
            <Tooltip label="Delete" placement="bottom">
              <Button
                variant="ghost"
                size="sm"
                shape="round"
                icon={Trash}
                aria-label={`Delete ${artifact.title}`}
                onClick={(event) => {
                  event.stopPropagation();
                  setConfirmDelete(true);
                }}
              />
            </Tooltip>
          </div>
        )}

        {/* Inline delete confirmation overlay */}
        {confirmDelete && (
          <div
            role="alertdialog"
            aria-label={`Delete ${artifact.title}`}
            onClick={(event) => {
              event.stopPropagation();
            }}
            className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-bg/95 p-4 text-center"
          >
            <p className="line-clamp-2 text-body-strong text-primary">Delete “{artifact.title}”?</p>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setConfirmDelete(false);
                }}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  setConfirmDelete(false);
                  onDelete(artifact);
                }}
              >
                Delete
              </Button>
            </div>
          </div>
        )}
      </div>

      <Tooltip label={details} className="w-full min-w-0">
        <button
          type="button"
          onClick={() => {
            onOpen(artifact);
          }}
          className="min-w-0 flex-1 cursor-pointer rounded-sm px-0.5 text-left focus-visible:bg-elevated"
        >
          <span className="flex min-w-0 items-center gap-2">
            {artifact.kind === 'design' || artifact.kind === 'change' ? (
              <KindIcon className="size-icon-md shrink-0 text-muted" aria-label={kindMeta.label} />
            ) : (
              <FileMark
                name={artifactFilename(artifact)}
                className="size-icon-md"
                role="img"
                aria-hidden={undefined}
                aria-label={kindMeta.label}
              />
            )}
            <span className="truncate text-body-strong text-primary group-hover:text-accent">
              {artifact.title}
            </span>
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-caption text-muted">
            {provider && <ModelIcon provider={PROVIDER_MARKS[provider]} size={13} />}
            {/* The mark already names the agent, so the chat gets the room. */}
            <span className={provider && context ? 'sr-only' : 'shrink-0 text-secondary'}>
              {author}
            </span>
            {context && <span className="truncate">{provider ? context : `· ${context}`}</span>}
            <span className="ml-auto shrink-0 tabular-nums">
              {artifact.archived ? 'Archived' : time}
            </span>
          </span>
        </button>
      </Tooltip>
    </article>
  );
}

/** An artifact's picture: what it says or looks like, filling the box it is in. */
export function ArtifactThumbnailStage({
  artifact,
  objectUrl,
}: {
  artifact: ArtifactRecord;
  objectUrl: string | null;
}) {
  switch (artifact.kind) {
    case 'image':
      return (
        <ImageThumbnail
          key={objectUrl}
          imageUrl={objectUrl}
          title={artifact.title}
          ext={artifact.ext}
        />
      );
    case 'table': {
      if (isWorkbook(artifact.ext)) return <FileStage artifact={artifact} />;
      const { headers, rows } = parseDelimitedTable(artifact.previewText, {
        maxRows: 6,
        maxCols: 4,
        delimiter:
          artifact.ext.toLowerCase() === '.tsv' || artifact.mimeType === 'text/tab-separated-values'
            ? '\t'
            : artifact.ext.toLowerCase() === '.csv'
              ? ','
              : undefined,
      });
      return <SheetThumbnail rows={headers.length ? [headers, ...rows] : []} />;
    }
    case 'design':
      return <DesignThumbnail artifact={artifact} />;
    case 'change':
      return <ChangeThumbnail artifact={artifact} />;
    case 'file':
      return <FileStage artifact={artifact} />;
    case 'doc':
      return <DocThumbnail artifact={artifact} />;
  }
}

function DocThumbnail({ artifact }: { artifact: ArtifactRecord }) {
  const lines = cleanMarkdownExcerpt(artifact.previewText, 6);
  const title = artifact.title
    .replace(/\.(?:mdx?|markdown|txt)$/i, '')
    .replace(/[*_`~]/g, '')
    .trim();
  if (lines[0]?.toLowerCase() === title.toLowerCase()) lines.shift();
  if (!lines.length) return <FileStage artifact={artifact} />;

  return (
    <div className="relative size-full overflow-hidden bg-surface p-3 text-left">
      <div className="space-y-1 text-caption text-secondary">
        {lines.map((line, idx) => (
          <p key={idx} className="line-clamp-2 break-words">
            {line}
          </p>
        ))}
      </div>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-surface to-transparent"
      />
    </div>
  );
}

function DesignThumbnail({ artifact }: { artifact: ArtifactRecord }) {
  const canvasId = artifact.designLink?.canvasId ?? '';
  const cover = useCanvasCover(canvasId);
  if (cover) {
    return (
      <img
        src={cover}
        alt={artifact.designLink?.frameName ?? artifact.title}
        loading="lazy"
        className="size-full object-cover object-top"
      />
    );
  }
  return (
    <div className="flex size-full flex-col items-center justify-center gap-2 bg-elevated/45 p-5 text-center">
      <div className="flex size-10 items-center justify-center rounded-xl bg-surface shadow-sm">
        <DesignCanvasFilled className="size-5 text-muted" aria-hidden="true" />
      </div>
    </div>
  );
}

function ImageThumbnail({
  imageUrl,
  title,
  ext,
}: {
  imageUrl: string | null;
  title: string;
  ext: string;
}) {
  const [failed, setFailed] = useState(false);
  if (!imageUrl || failed) {
    return (
      <div className="flex size-full flex-col items-center justify-center gap-1.5 bg-elevated/45 text-muted">
        {failed ? (
          <MissingPicture className="size-control-md" />
        ) : (
          <StickyNote className="size-icon-lg" />
        )}
        <span className="text-caption">{ext.replace(/^\./, '') || 'image'}</span>
      </div>
    );
  }
  return (
    <img
      src={imageUrl}
      alt={title}
      loading="lazy"
      onError={() => {
        setFailed(true);
      }}
      className="size-full object-cover"
    />
  );
}

function ChangeThumbnail({ artifact }: { artifact: ArtifactRecord }) {
  const link = artifact.changeLink;
  return (
    <div className="flex size-full flex-col justify-between bg-surface p-4">
      <div className="flex items-center gap-2">
        {link?.prNumber ? (
          <GitPullRequest className="size-4 shrink-0 text-success" aria-hidden="true" />
        ) : (
          <GitBranch className="size-4 shrink-0 text-accent" aria-hidden="true" />
        )}
        <span className="truncate text-body-strong text-primary">
          {link?.prNumber ? `PR #${String(link.prNumber)}` : (link?.branch ?? 'Change summary')}
        </span>
      </div>
      <p className="line-clamp-3 text-caption text-secondary">
        {link?.summary ?? (artifact.previewText || 'Captured change notes')}
      </p>
    </div>
  );
}

function FileStage({ artifact }: { artifact: ArtifactRecord }) {
  return (
    <div className="relative flex size-full items-center justify-center bg-surface">
      <LibraryFileThumb
        id={artifact.id}
        version={artifact.currentVersion}
        fileName={artifactFilename(artifact)}
        excerpt={artifact.previewText}
      />
    </div>
  );
}
