import { lazy, Suspense, useEffect, useState } from 'react';
import {
  ExternalLink,
  StickyNote,
  Lock,
  DesignCanvasFilled,
  ImageOff,
  Pin,
  PinOff,
} from '@droidex/icons';
import type { ArtifactRecord } from '@droidex/protocol';
import type { ParsedLibraryArtifactRef } from './libraryArtifactTags';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { composerDraftKey } from '../composer-drafts/composerDrafts';
import { activeDraftTileId } from '../tabs/tabNavigation';
import { useCanvasCover } from '../canvas/canvasCovers';
import { toast } from '../../lib/toast';
import {
  buildLibraryObjectUrl,
  deleteLibraryArtifact,
  loadBridgeHttpInfo,
  readLibraryArtifact,
  updateLibraryArtifact,
} from './libraryClient';
import { ARTIFACT_KIND_META } from './libraryFormat';
import { stageLibraryArtifact, stageLibraryArtifactForNextDraft } from './stagedLibraryArtifacts';

const LazyArtifactViewerDialog = lazy(async () => {
  const mod = await import('./ArtifactViewerDialog');
  return { default: mod.ArtifactViewerDialog };
});

/**
 * Tactile in-chat artifact thumbnail card: calm visual preview on top, crisp title
 * and quiet metadata below, plus Share/Open and Pin actions. Clicking anywhere on
 * the thumbnail or card opens the artifact directly over the chat.
 */
export function ChatArtifactCard({ item }: { item: ParsedLibraryArtifactRef }) {
  const dispatch = useStoreDispatch();
  const activeDraftKey = useStoreSelector((state) =>
    composerDraftKey(state.activeAppSessionId, activeDraftTileId(state)),
  );
  const [viewerArtifact, setViewerArtifact] = useState<ArtifactRecord | null>(null);
  const [opening, setOpening] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [httpInfo, setHttpInfo] = useState<{ port: number; token: string } | null>(null);

  useEffect(() => {
    if (item.kind !== 'image' && !viewerArtifact) return;
    let active = true;
    void loadBridgeHttpInfo()
      .then((info) => {
        if (active) setHttpInfo(info);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [item.kind, viewerArtifact]);

  const objectUrl = (id: string, options?: { version?: number; download?: boolean }) =>
    httpInfo ? buildLibraryObjectUrl(httpInfo, id, options) : null;

  const openViewer = async () => {
    if (opening) return;
    setOpening(true);
    try {
      const response = await readLibraryArtifact(item.id);
      setPinned(response.artifact.pinned);
      setViewerArtifact(response.artifact);
    } catch {
      // Fallback: navigate to Library directly if the artifact could not be read inline.
      dispatch({ type: 'OPEN_LIBRARY', tab: 'artifacts', artifactId: item.id });
    } finally {
      setOpening(false);
    }
  };

  const togglePin = async () => {
    try {
      const nextPinned = !pinned;
      await updateLibraryArtifact({ id: item.id, pinned: nextPinned });
      setPinned(nextPinned);
      toast.success(nextPinned ? 'Pinned to Library' : 'Unpinned');
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not update pin.');
    }
  };

  const kindLabel = ARTIFACT_KIND_META[item.kind].label;

  return (
    <>
      <div className="group/card w-72 overflow-hidden rounded-2xl bg-surface shadow-sm transition-colors duration-150 ease-out hover:bg-raised">
        {/* Clickable visual thumbnail */}
        <button
          type="button"
          onClick={() => {
            void openViewer();
          }}
          aria-label={`View ${item.title}`}
          className="relative block h-28 w-full cursor-pointer overflow-hidden bg-elevated/75 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus-ring"
        >
          <ChatArtifactThumb
            item={item}
            imageUrl={item.kind === 'image' ? objectUrl(item.id) : null}
          />
        </button>

        {/* Footer matching tactile editorial card */}
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <button
            type="button"
            onClick={() => {
              void openViewer();
            }}
            className="min-w-0 flex-1 cursor-pointer text-left focus-visible:outline-none"
          >
            <div className="line-clamp-2 text-body-strong leading-snug text-primary transition-colors group-hover/card:text-accent">
              {item.title}
            </div>
            <div className="mt-1 flex items-center gap-1.5 text-caption text-muted">
              <span>{kindLabel}</span>
              <span aria-hidden="true">·</span>
              <Lock className="size-3 shrink-0" aria-hidden="true" />
              <span>Library</span>
              {item.version && item.version !== 'v1' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{item.version}</span>
                </>
              )}
            </div>
          </button>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              aria-label={`Open ${item.title} in Library`}
              title="Open in Library"
              onClick={() => {
                dispatch({ type: 'OPEN_LIBRARY', tab: 'artifacts', artifactId: item.id });
              }}
              className="flex size-8 cursor-pointer items-center justify-center rounded-lg text-secondary transition-colors hover:bg-active hover:text-primary"
            >
              <ExternalLink className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={pinned ? `Unpin ${item.title}` : `Pin ${item.title}`}
              title={pinned ? 'Unpin' : 'Pin'}
              onClick={() => {
                void togglePin();
              }}
              className={`flex size-8 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-active ${
                pinned ? 'text-accent' : 'text-secondary hover:text-primary'
              }`}
            >
              {pinned ? (
                <PinOff className="size-4" aria-hidden="true" />
              ) : (
                <Pin className="size-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </div>

      {viewerArtifact && (
        <Suspense fallback={null}>
          <LazyArtifactViewerDialog
            artifact={viewerArtifact}
            objectUrl={objectUrl}
            onUpdate={async (patch) => {
              const snapshot = await updateLibraryArtifact(patch);
              const refreshed = snapshot.artifacts.find((a) => a.id === viewerArtifact.id);
              if (refreshed) {
                setViewerArtifact(refreshed);
                setPinned(refreshed.pinned);
              }
            }}
            onDelete={async (id) => {
              await deleteLibraryArtifact(id);
              setViewerArtifact(null);
            }}
            onAddToChat={(artifact, content) => {
              if (activeDraftKey) {
                stageLibraryArtifact(activeDraftKey, { artifact, content });
              } else {
                stageLibraryArtifactForNextDraft({ artifact, content });
              }
              setViewerArtifact(null);
              toast.success(`Attached "${artifact.title}"`);
            }}
            onClose={() => {
              setViewerArtifact(null);
            }}
          />
        </Suspense>
      )}
    </>
  );
}

function ChatArtifactThumb({
  item,
  imageUrl,
}: {
  item: ParsedLibraryArtifactRef;
  imageUrl: string | null;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (item.kind === 'design' && item.canvasId) {
    return <DesignCoverThumb canvasId={item.canvasId} title={item.title} />;
  }
  if (item.kind === 'image' && imageUrl && imageUrl !== failedUrl) {
    return (
      <img
        src={imageUrl}
        onError={() => {
          setFailedUrl(imageUrl);
        }}
        alt={item.title}
        loading="lazy"
        className="size-full object-cover transition-transform duration-300 ease-smooth-out group-hover/card:scale-103"
      />
    );
  }
  const Placeholder = imageUrl ? ImageOff : StickyNote;
  return (
    <div className="flex size-full items-center justify-center text-muted transition-colors group-hover/card:text-secondary">
      {item.kind === 'design' ? (
        <DesignCanvasFilled className="size-6 text-presence-violet" aria-hidden="true" />
      ) : (
        <Placeholder className="size-6" aria-hidden="true" />
      )}
    </div>
  );
}

function DesignCoverThumb({ canvasId, title }: { canvasId: string; title: string }) {
  const cover = useCanvasCover(canvasId);
  if (cover) {
    return (
      <img
        src={cover}
        alt={title}
        className="size-full object-cover object-top transition-transform duration-300 ease-smooth-out group-hover/card:scale-103"
      />
    );
  }
  return (
    <div className="flex size-full items-center justify-center text-muted transition-colors group-hover/card:text-secondary">
      <DesignCanvasFilled className="size-6 text-presence-violet" aria-hidden="true" />
    </div>
  );
}
