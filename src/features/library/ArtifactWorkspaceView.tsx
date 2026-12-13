// Full-bleed workspace viewer/editor for any Library artifact.
// Renders directly inside the Library page (no cramped modal) and also powers
// the full-screen dialog when opened from an in-chat artifact card.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ChatPlus,
  Check,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  GitBranch,
  GitPullRequest,
  ImageOff,
  DesignCanvasFilled,
  Pin,
  PinOff,
  Trash,
} from '@droidex/icons';
import type {
  ArtifactContentResponse,
  ArtifactRecord,
  CanvasFrame,
  CanvasSnapshot,
} from '@droidex/protocol';
import { canvasPreviewUrl } from '../../lib/desktop';
import { toast } from '../../lib/toast';
import { canvasClient, reportPreview } from '../canvas/canvasClient';
import { coverRevision, useCanvasCover } from '../canvas/canvasCovers';
import { DesignPreview } from '../canvas/DesignPreview';
import { useCanvases } from '../canvas/useCanvases';
import { useOpenCanvas } from '../canvas/useOpenCanvas';
import { PreviewBusyChip, PreviewProblem } from '../../components/files/PreviewStatus';
import { Button } from '../../components/ui/Button';
import { Menu } from '../../components/ui/Menu';
import { Tooltip } from '../../components/ui/Tooltip';
import { useStoreSelector } from '../../hooks/useStore';
import { WINDOW_CONTROLS_LEAD_PX } from '../../lib/windowChrome';
import { readLibraryArtifact } from './libraryClient';
import {
  ARTIFACT_KIND_META,
  formatFileSize,
  formatRelativeTime,
  isWorkbook,
  triggerDownload,
} from './libraryFormat';
import { DocStudioView } from './DocStudioView';
import { SheetStudioView } from './SheetStudioView';
import { WorkbookPreview } from './WorkbookPreview';

interface ArtifactWorkspaceViewProps {
  artifact: ArtifactRecord;
  objectUrl: (id: string, options?: { version?: number; download?: boolean }) => string | null;
  onBack: () => void;
  onUpdate: (patch: {
    id: string;
    title?: string;
    content?: string;
    tags?: string[];
    pinned?: boolean;
    archived?: boolean;
    note?: string;
    restoreVersion?: number;
  }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onAddToChat: (artifact: ArtifactRecord, content?: string) => void;
}

export function ArtifactWorkspaceView({
  artifact,
  objectUrl,
  onBack,
  onUpdate,
  onDelete,
  onAddToChat,
}: ArtifactWorkspaceViewProps) {
  const [detail, setDetail] = useState<ArtifactContentResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canvasId = artifact.kind === 'design' ? artifact.designLink?.canvasId : undefined;
  const needsContent =
    artifact.kind !== 'design' && artifact.kind !== 'image' && !isWorkbook(artifact.ext);
  const [snapshot, setSnapshot] = useState<CanvasSnapshot | null>(() =>
    canvasId ? canvasClient.snapshotOf(canvasId) : null,
  );
  const [showFallback, setShowFallback] = useState(false);

  useEffect(() => {
    if (!canvasId) return;
    return canvasClient.subscribeCanvas(canvasId, setSnapshot);
  }, [canvasId]);

  // Missing boards never send a snapshot. Allow the saved cover to stand
  // alone once the normal loading delay has passed.
  useEffect(() => {
    if (!canvasId || snapshot) return;
    const timer = window.setTimeout(() => {
      setShowFallback(true);
    }, 300);
    return () => {
      window.clearTimeout(timer);
    };
  }, [canvasId, snapshot]);

  useEffect(() => {
    let active = true;
    setError(null);
    void readLibraryArtifact(artifact.id)
      .then((res) => {
        if (active) setDetail(res);
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : 'Could not read artifact.');
      });
    return () => {
      active = false;
    };
  }, [artifact.id, artifact.currentVersion]);

  const currentDetail = detail?.artifact.id === artifact.id ? detail : null;
  const waiting = (needsContent && !currentDetail) || (!!canvasId && !snapshot && !showFallback);

  useEffect(() => {
    if (error && !waiting) toast.error(error);
  }, [error, waiting]);

  useEffect(() => {
    if (!waiting) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onBack();
    };
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('keydown', escape);
    };
  }, [waiting, onBack]);

  if (error && waiting) {
    return (
      <div className="h-full bg-bg">
        <PreviewProblem title="Could not open artifact" detail={error}>
          <Button icon={ArrowLeft} onClick={onBack}>
            Back
          </Button>
        </PreviewProblem>
      </div>
    );
  }
  if (waiting) return <PreviewBusyChip label="Opening artifact…" />;

  const downloadUrl = objectUrl(artifact.id, { download: true });
  const previewUrl =
    artifact.kind === 'image' || artifact.ext === '.xlsx'
      ? objectUrl(artifact.id, { version: artifact.currentVersion })
      : null;

  if (artifact.kind === 'doc' && currentDetail && !currentDetail.truncated) {
    return (
      <DocStudioView
        key={artifact.id}
        artifact={artifact}
        detail={currentDetail}
        onBack={onBack}
        onSave={onUpdate}
        onDelete={onDelete}
        onAddToChat={onAddToChat}
        downloadUrl={downloadUrl}
      />
    );
  }

  if (
    artifact.kind === 'table' &&
    currentDetail &&
    !currentDetail.truncated &&
    !isWorkbook(artifact.ext)
  ) {
    return (
      <SheetStudioView
        key={artifact.id}
        artifact={artifact}
        detail={currentDetail}
        onBack={onBack}
        onSave={onUpdate}
        onDelete={onDelete}
        onAddToChat={onAddToChat}
        downloadUrl={downloadUrl}
      />
    );
  }

  return (
    <MediaArtifactView
      key={artifact.id}
      artifact={artifact}
      detail={currentDetail}
      snapshot={snapshot}
      previewUrl={previewUrl}
      downloadUrl={downloadUrl}
      onBack={onBack}
      onUpdate={onUpdate}
      onDelete={onDelete}
      onAddToChat={onAddToChat}
    />
  );
}

function MediaArtifactView({
  artifact,
  detail,
  snapshot,
  previewUrl,
  downloadUrl,
  onBack,
  onUpdate,
  onDelete,
  onAddToChat,
}: {
  artifact: ArtifactRecord;
  detail: ArtifactContentResponse | null;
  snapshot: CanvasSnapshot | null;
  previewUrl: string | null;
  downloadUrl: string | null;
  onBack: () => void;
  onUpdate: ArtifactWorkspaceViewProps['onUpdate'];
  onDelete: (id: string) => Promise<void>;
  onAddToChat: (artifact: ArtifactRecord, content?: string) => void;
}) {
  const sidebarCollapsed = useStoreSelector((s) => s.sidebarCollapsed);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copied, setCopied] = useState(false);

  const kindMeta = ARTIFACT_KIND_META[artifact.kind];
  const content = detail?.content ?? artifact.previewText;
  const backdropDismissible = artifact.kind === 'design' || artifact.kind === 'image';

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || moreOpen || confirmDelete) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      onBack();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [moreOpen, confirmDelete, onBack]);

  const copyTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    if (!content) return;
    await navigator.clipboard.writeText(content);
    setCopied(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopied(false);
    }, 1600);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <header
        data-electron-drag-region
        style={sidebarCollapsed ? { paddingLeft: WINDOW_CONTROLS_LEAD_PX } : undefined}
        className="flex h-12 shrink-0 items-center justify-between gap-4 bg-surface/40 px-4"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Tooltip label="Back to Library" placement="bottom">
            <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={onBack}>
              Library
            </Button>
          </Tooltip>
          <span className="select-none text-caption text-muted/60" aria-hidden="true">
            /
          </span>
          <span className="truncate text-body-strong text-primary">{artifact.title}</span>
          <span className="shrink-0 select-none text-caption text-muted/60" aria-hidden="true">
            ·
          </span>
          <span className="shrink-0 text-caption tabular-nums text-muted">
            {kindMeta.label} · {formatRelativeTime(artifact.updatedAt)}
            {artifact.sizeBytes > 0 ? ` · ${formatFileSize(artifact.sizeBytes)}` : ''}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {(artifact.kind === 'file' || artifact.kind === 'change') && content && (
            <Tooltip label={copied ? 'Copied' : 'Copy contents'} placement="bottom">
              <Button
                variant="ghost"
                size="sm"
                icon={copied ? Check : Copy}
                onClick={() => {
                  void handleCopy();
                }}
              >
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </Tooltip>
          )}
          <Tooltip label="Attach to chat" placement="bottom">
            <Button
              variant="secondary"
              size="sm"
              icon={ChatPlus}
              onClick={() => {
                onAddToChat(artifact, detail?.content);
              }}
            >
              Add to chat
            </Button>
          </Tooltip>
          <Tooltip label="Delete" placement="bottom">
            <Button
              variant="ghost"
              size="sm"
              icon={Trash}
              aria-label="Delete artifact"
              onClick={() => {
                setConfirmDelete(true);
              }}
            />
          </Tooltip>
          <Tooltip label="More actions" placement="bottom" disabled={moreOpen}>
            <Button
              ref={moreBtnRef}
              variant="ghost"
              size="sm"
              icon={Ellipsis}
              aria-label="Artifact actions"
              aria-expanded={moreOpen}
              onClick={() => {
                setMoreOpen((prev) => !prev);
              }}
            />
          </Tooltip>
          <Menu
            open={moreOpen}
            anchorRef={moreBtnRef}
            label="Artifact actions"
            placement="bottom-end"
            width={210}
            onClose={() => {
              setMoreOpen(false);
            }}
          >
            <Menu.Item
              icon={artifact.pinned ? PinOff : Pin}
              onSelect={() => {
                void onUpdate({ id: artifact.id, pinned: !artifact.pinned });
              }}
            >
              {artifact.pinned ? 'Unpin' : 'Pin to top'}
            </Menu.Item>
            {downloadUrl && (
              <Menu.Item
                icon={Download}
                onSelect={() => {
                  triggerDownload(downloadUrl, artifact.title);
                }}
              >
                Download
              </Menu.Item>
            )}
            <Menu.Divider />
            <Menu.Item
              icon={artifact.archived ? ArchiveRestore : Archive}
              onSelect={() => {
                void onUpdate({ id: artifact.id, archived: !artifact.archived });
              }}
            >
              {artifact.archived ? 'Restore from archive' : 'Archive'}
            </Menu.Item>
            <Menu.Item
              icon={Trash}
              danger
              onSelect={() => {
                setConfirmDelete(true);
              }}
            >
              Delete
            </Menu.Item>
          </Menu>
        </div>
      </header>

      {confirmDelete && (
        <div className="flex items-center justify-between gap-3 bg-danger-soft px-5 py-2.5 text-label text-danger">
          <span>Delete “{artifact.title}” permanently?</span>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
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
                void onDelete(artifact.id).then(onBack);
              }}
            >
              Delete
            </Button>
          </div>
        </div>
      )}

      <div
        className={`min-h-0 flex-1 overflow-y-auto p-6 sm:p-10 ${backdropDismissible ? 'cursor-pointer' : ''}`}
        onClick={(event) => {
          if (backdropDismissible && event.target === event.currentTarget) {
            onBack();
          }
        }}
      >
        {artifact.kind === 'design' ? (
          <DesignFullStage artifact={artifact} snapshot={snapshot} onBackdropClick={onBack} />
        ) : artifact.kind === 'image' ? (
          <ImageFullStage imageUrl={previewUrl} title={artifact.title} onBackdropClick={onBack} />
        ) : artifact.ext === '.xlsx' ? (
          <WorkbookPreview key={artifact.currentVersion} url={previewUrl} />
        ) : (
          <div className="mx-auto max-w-4xl space-y-4">
            {artifact.kind === 'change' && artifact.changeLink && (
              <div className="flex flex-wrap items-center gap-3 rounded-xl bg-surface px-4 py-3 text-label text-secondary shadow-sm">
                {artifact.changeLink.prNumber ? (
                  <GitPullRequest className="size-4 text-success" aria-hidden="true" />
                ) : (
                  <GitBranch className="size-4 text-accent" aria-hidden="true" />
                )}
                <span className="font-medium text-primary">
                  {artifact.changeLink.prNumber
                    ? `PR #${String(artifact.changeLink.prNumber)}`
                    : (artifact.changeLink.branch ?? 'Change summary')}
                </span>
                {artifact.changeLink.summary && (
                  <span className="text-secondary">{artifact.changeLink.summary}</span>
                )}
              </div>
            )}
            <pre className="overflow-x-auto rounded-xl bg-surface p-5 font-mono text-code-sm leading-relaxed text-primary shadow-sm">
              {detail?.truncated && 'Preview truncated. Download the full file to edit it.\n\n'}
              {content || 'No preview available for this file.'}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}

function pickCanvasFrame(snapshot: CanvasSnapshot | null, frameId?: string): CanvasFrame | null {
  if (!snapshot) return null;
  if (frameId) {
    const exact = snapshot.frames.find((item) => item.designId === frameId);
    if (exact) return exact;
  }
  return (
    snapshot.frames.find((item) => item.build.status === 'ready') ?? snapshot.frames.at(0) ?? null
  );
}

function frameRevisionId(frame: CanvasFrame | null): string | null {
  if (!frame) return null;
  if (frame.build.status === 'ready') return frame.build.revisionId;
  return frame.revisionId;
}

/**
 * Full-resolution live Canvas design viewer. Renders the actual built frame
 * via `<DesignPreview>` (vector-sharp live webview scaled cleanly to fit the
 * stage) instead of stretching a 480px card thumbnail.
 */
function DesignFullStage({
  artifact,
  snapshot,
  onBackdropClick,
}: {
  artifact: ArtifactRecord;
  snapshot: CanvasSnapshot | null;
  onBackdropClick: () => void;
}) {
  const link = artifact.designLink;
  const canvasId = link?.canvasId ?? '';
  const cover = useCanvasCover(canvasId);
  const { canvases } = useCanvases(Boolean(canvasId));
  const { openCanvas, startCanvasChat } = useOpenCanvas();

  const stageRef = useRef<HTMLDivElement>(null);
  const [stageWidth, setStageWidth] = useState(0);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      setStageWidth(el.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, []);

  const readArtifact = useCallback(
    (cId: string, designId: string, revisionId: string) =>
      canvasClient.readArtifact(cId, designId, revisionId),
    [],
  );

  const frame = pickCanvasFrame(snapshot, link?.frameId);
  const liveRevision = frameRevisionId(frame);
  const canRenderLive = Boolean(canvasId && frame && liveRevision && canvasPreviewUrl() !== null);

  const naturalWidth = Math.max(320, frame?.rect.width ?? 1280);
  const naturalHeight = Math.max(240, frame?.rect.height ?? 800);
  const fitScale = stageWidth > 0 ? Math.min(1, stageWidth / naturalWidth) : 1;
  const scaledHeight = Math.max(240, Math.round(naturalHeight * fitScale));

  const matchedBoard =
    canvases.status === 'listed'
      ? canvases.summaries.find((item) => item.canvasId === canvasId)
      : undefined;
  const boardName =
    matchedBoard && matchedBoard.name.trim() !== '' ? matchedBoard.name.trim() : undefined;
  const trimmedFrameName = frame && frame.name.trim() !== '' ? frame.name.trim() : undefined;
  const displayTitle = trimmedFrameName ?? link?.frameName ?? artifact.title;

  const handleOpenInCanvas = () => {
    if (!canvasId) return;
    if (canvases.status === 'listed') {
      const match = canvases.summaries.find((item) => item.canvasId === canvasId);
      if (match) {
        openCanvas(match);
        return;
      }
    }
    startCanvasChat(canvasId);
  };

  return (
    <div
      className="mx-auto flex max-w-5xl flex-col items-center gap-5"
      onClick={(event) => {
        if (event.target === event.currentTarget) onBackdropClick();
      }}
    >
      <div
        ref={stageRef}
        className="w-full cursor-default overflow-hidden rounded-xl bg-surface shadow-lg"
      >
        {canRenderLive && frame && liveRevision ? (
          <div
            className="relative mx-auto overflow-hidden"
            style={{
              width: Math.round(naturalWidth * fitScale),
              height: scaledHeight,
            }}
          >
            <div
              style={{
                width: naturalWidth,
                height: naturalHeight,
                transform: `scale(${String(fitScale)})`,
                transformOrigin: 'top left',
              }}
            >
              <DesignPreview
                canvasId={canvasId}
                frame={frame}
                revisionId={liveRevision}
                loadingPreview={
                  cover &&
                  snapshot &&
                  coverRevision(snapshot.frames)?.designId === frame.designId ? (
                    <img src={cover} alt="" className="size-full object-cover object-top" />
                  ) : undefined
                }
                readArtifact={readArtifact}
                reportPreview={reportPreview}
              />
            </div>
          </div>
        ) : cover ? (
          <div className="flex items-center justify-center bg-elevated/35 p-6">
            <img
              src={cover}
              alt={displayTitle}
              className="max-w-lg rounded-lg object-contain shadow-sm"
            />
          </div>
        ) : (
          <div className="flex h-80 flex-col items-center justify-center gap-3 bg-elevated/40 text-muted">
            <DesignCanvasFilled className="size-10 text-presence-violet" aria-hidden="true" />
            <p className="text-body-strong text-primary">{displayTitle}</p>
            <p className="text-caption text-muted">
              Open this board in Canvas to view and edit live frames.
            </p>
          </div>
        )}
      </div>

      <div className="flex w-full cursor-default flex-wrap items-center justify-between gap-4 rounded-xl bg-surface px-5 py-4 shadow-sm">
        <div className="min-w-0">
          <h2 className="truncate text-heading text-primary">{displayTitle}</h2>
          <p className="mt-0.5 text-caption text-muted">
            {boardName && boardName !== displayTitle ? `${boardName} · ` : ''}
            Canvas design · Updated {formatRelativeTime(artifact.updatedAt)}
          </p>
        </div>
        {canvasId && (
          <Button variant="primary" size="md" icon={ExternalLink} onClick={handleOpenInCanvas}>
            Open in Canvas
          </Button>
        )}
      </div>
    </div>
  );
}

function ImageFullStage({
  imageUrl,
  title,
  onBackdropClick,
}: {
  imageUrl: string | null;
  title: string;
  onBackdropClick: () => void;
}) {
  const [failed, setFailed] = useState(false);
  if (!imageUrl || failed) {
    return (
      <div className="flex h-96 flex-col items-center justify-center gap-2 text-muted">
        <ImageOff className="size-10" aria-hidden="true" />
        <span className="text-body">Image preview unavailable</span>
      </div>
    );
  }
  return (
    <div
      className="flex min-h-96 items-center justify-center"
      onClick={(event) => {
        if (event.target === event.currentTarget) onBackdropClick();
      }}
    >
      <img
        src={imageUrl}
        alt={title}
        onError={() => {
          setFailed(true);
        }}
        className="max-h-screen max-w-full cursor-default rounded-xl object-contain shadow-lg"
      />
    </div>
  );
}
