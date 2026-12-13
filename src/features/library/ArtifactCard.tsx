import { useState } from 'react';
import {
  ChatPlus,
  FileText,
  GitBranch,
  GitPullRequest,
  ImageOff,
  PaletteFilled,
  Pin,
  PinOff,
  Trash,
} from '@droidex/icons';
import type { ArtifactRecord } from '@droidex/protocol';
import { ModelIcon } from '../../components/ModelIcon';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../providers/providerIdentity';
import { SheetThumbnail, WorkbookPreview } from './WorkbookPreview';
import { useCanvasCover } from '../canvas/canvasCovers';
import { Button } from '../../components/ui/Button';
import { Tooltip } from '../../components/ui/Tooltip';
import { cn } from '../../components/ui/cn';
import {
  ARTIFACT_KIND_META,
  cleanMarkdownExcerpt,
  formatRelativeTime,
  isWorkbook,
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

function artifactAuthor(artifact: ArtifactRecord): string {
  if (artifact.authorKind === 'user') return 'You';
  if (artifact.provider) return PROVIDER_LABELS[artifact.provider];
  if (artifact.designLink) return 'Canvas';
  if (artifact.tags.includes('chat')) return 'Chat';
  if (artifact.tags.includes('project')) return 'Project';
  if (artifact.tags.includes('output')) return 'Session output';
  if (artifact.tags.includes('workspace')) return 'Workspace';
  if (artifact.tags.includes('image')) return 'Generated image';
  return 'Agent';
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
  const kindMeta = ARTIFACT_KIND_META[artifact.kind];
  const KindIcon = kindMeta.icon;
  const provider = artifact.authorKind === 'agent' ? artifact.provider : undefined;
  const author = artifactAuthor(artifact);
  const context = [projectTitle, artifact.threadTitle, artifact.modelId].find(
    (label) => label && label !== artifact.title && label !== author,
  );
  const time = formatRelativeTime(artifact.updatedAt);
  const details = Array.from(
    new Set(
      [
        artifact.title,
        [author, artifact.modelId].filter(Boolean).join(' · '),
        projectTitle,
        artifact.threadTitle,
        new Date(artifact.updatedAt).toLocaleString(),
      ].filter(Boolean),
    ),
  ).join('\n');
  const [confirmDelete, setConfirmDelete] = useState(false);

  return (
    <article className={cn('group flex min-w-0 flex-col gap-2', artifact.archived && 'opacity-65')}>
      <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-surface shadow-sm transition-all duration-200 ease-out group-hover:-translate-y-0.5 group-hover:shadow-md">
        <button
          type="button"
          onClick={() => {
            onOpen(artifact);
          }}
          aria-label={`Open ${artifact.title}`}
          className="block size-full cursor-pointer text-left focus-visible:bg-elevated"
        >
          <ArtifactThumbnailStage artifact={artifact} objectUrl={objectUrl} />
        </button>

        {/* Quiet pinned indicator at rest */}
        {artifact.pinned && !confirmDelete && (
          <span
            className="pointer-events-none absolute left-2.5 top-2.5 inline-flex size-6 items-center justify-center rounded-full bg-raised/85 text-accent shadow-sm backdrop-blur-sm group-hover:opacity-0"
            aria-label="Pinned"
          >
            <Pin className="size-3" aria-hidden="true" />
          </span>
        )}

        {!confirmDelete && (
          <div className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-raised/90 p-1 can-hover:opacity-0 shadow-sm backdrop-blur-sm transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100">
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
            className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-bg/90 p-4 text-center backdrop-blur-sm"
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
            <KindIcon
              className={cn(
                'size-icon-sm shrink-0',
                artifact.kind === 'design' ? 'text-presence-violet' : 'text-muted',
              )}
              aria-label={kindMeta.label}
            />
            <span className="truncate text-body-strong text-primary group-hover:text-accent">
              {artifact.title}
            </span>
          </span>
          <span className="mt-1 flex min-w-0 items-center gap-1.5 text-caption text-muted">
            {provider && <ModelIcon provider={PROVIDER_MARKS[provider]} size={13} />}
            <span className="shrink-0 text-secondary">{author}</span>
            {context && <span className="truncate">· {context}</span>}
            <span className="ml-auto shrink-0 tabular-nums">
              {artifact.archived ? 'Archived' : time}
            </span>
          </span>
        </button>
      </Tooltip>
    </article>
  );
}

function ArtifactThumbnailStage({
  artifact,
  objectUrl,
}: {
  artifact: ArtifactRecord;
  objectUrl: string | null;
}) {
  switch (artifact.kind) {
    case 'image':
      return <ImageThumbnail imageUrl={objectUrl} title={artifact.title} ext={artifact.ext} />;
    case 'table': {
      if (artifact.ext === '.xlsx')
        return <WorkbookPreview key={artifact.currentVersion} url={objectUrl} compact />;
      if (isWorkbook(artifact.ext)) return <FileThumbnail artifact={artifact} />;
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
      return <FileThumbnail artifact={artifact} />;
    case 'doc':
      return <DocThumbnail artifact={artifact} />;
  }
}

function DocThumbnail({ artifact }: { artifact: ArtifactRecord }) {
  const lines = cleanMarkdownExcerpt(artifact.previewText, 8);
  const title = artifact.title
    .replace(/\.(?:mdx?|markdown|txt)$/i, '')
    .replace(/[*_`~]/g, '')
    .trim();
  if (lines[0]?.toLowerCase() === title.toLowerCase()) lines.shift();

  return (
    <div className="relative size-full overflow-hidden bg-surface p-4 text-left">
      {lines.length ? (
        <div className="space-y-1.5 text-caption text-secondary">
          {lines.map((line, idx) => (
            <p key={idx} className="line-clamp-3 break-words">
              {line}
            </p>
          ))}
        </div>
      ) : (
        <div className="flex size-full items-center justify-center text-muted">
          <FileText className="size-icon-lg" aria-hidden="true" />
        </div>
      )}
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
        className="size-full object-cover object-top transition-transform duration-300 ease-smooth-out group-hover:scale-103"
      />
    );
  }
  return (
    <div className="flex size-full flex-col items-center justify-center gap-2 bg-elevated/45 p-5 text-center">
      <div className="flex size-10 items-center justify-center rounded-xl bg-surface shadow-sm">
        <PaletteFilled className="size-5 text-presence-violet" aria-hidden="true" />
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
        <ImageOff className="size-icon-lg" aria-hidden="true" />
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
      className="size-full object-cover transition-transform duration-300 ease-smooth-out group-hover:scale-103"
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

function FileThumbnail({ artifact }: { artifact: ArtifactRecord }) {
  const snippet = artifact.previewText.trim();
  const extLabel = artifact.ext.replace(/^\./, '') || 'file';
  return (
    <div className="relative size-full bg-surface p-4">
      {snippet ? (
        <pre className="line-clamp-6 whitespace-pre-wrap break-words font-mono text-code-sm text-secondary">
          {snippet}
        </pre>
      ) : (
        <div className="flex size-full items-center justify-center">
          <span className="rounded-md bg-elevated px-2.5 py-1 font-mono text-label text-secondary">
            .{extLabel}
          </span>
        </div>
      )}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-surface to-transparent"
      />
    </div>
  );
}
