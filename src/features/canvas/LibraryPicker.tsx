// From library (spec §7): the saved frames, newest first, each with the
// picture it was saved with and the canvas it came from. What a pick does is
// the owner's: a board places a frame, the Design home starts its next canvas.

import { StickyNote } from '@droidex/icons';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { Dialog, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Field';
import { rowFill } from '../../components/ui/Row';
import { canvasClient } from './canvasClient';
import { canvasMessage } from './client';
import type { CanvasSummary, LibraryItem } from '@droidex/protocol';
import { useCanvases } from './useCanvases';

type Listing =
  | { status: 'loading' }
  /** `query` is the search these items answer, which the box may have moved past. */
  | { status: 'listed'; items: LibraryItem[]; query: string }
  | { status: 'failed'; message: string };

export function LibraryPicker({
  canvasId,
  onPick,
  onClose,
}: {
  /** The canvas a pick lands on, whose own items read "From this canvas"; null before it exists. */
  canvasId: string | null;
  /** Uses the item. The picker closes once it resolves and shows why it rejected. */
  onPick: (item: LibraryItem) => Promise<void>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const { listing, retry } = useLibraryItems(query);
  const { canvases } = useCanvases();
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const add = async (item: LibraryItem) => {
    if (adding !== null) return;
    setAdding(item.itemId);
    setError(null);
    try {
      await onPick(item);
      onClose();
    } catch (failure) {
      setError(canvasMessage(failure));
      setAdding(null);
    }
  };

  const origin = (item: LibraryItem) =>
    canvases.status === 'listed' ? originLabel(item, canvasId, canvases.summaries) : null;

  return (
    <Dialog
      onClose={onClose}
      dismissible={adding === null}
      initialFocusRef={searchRef}
      aria-busy={adding !== null}
      style={{ height: 'min(480px, 100%)' }}
    >
      <DialogTitle>From library</DialogTitle>
      <Input
        ref={searchRef}
        type="search"
        value={query}
        aria-label="Search the library"
        placeholder="Search saved frames"
        onChange={(event) => {
          setQuery(event.target.value);
        }}
        className="mt-3"
      />
      {error && (
        <p role="alert" className="mt-3 text-body text-danger">
          {error}
        </p>
      )}
      <DialogBody className="flex-1">
        {listing.status === 'loading' && (
          <p role="status" className="py-1 text-body text-muted">
            Reading the library…
          </p>
        )}
        {listing.status === 'failed' && (
          <div className="flex flex-col items-start gap-2 py-1">
            <p role="alert" className="text-body text-danger">
              {listing.message}
            </p>
            <Button size="sm" onClick={retry}>
              Try again
            </Button>
          </div>
        )}
        {listing.status === 'listed' && listing.items.length === 0 && (
          <p className="py-1 text-body text-muted">
            {listing.query === ''
              ? 'Nothing is saved yet. Select a frame and choose Save to library in the canvas menu.'
              : `No saved frame is named like “${listing.query}”.`}
          </p>
        )}
        {listing.status === 'listed' && listing.items.length > 0 && (
          // Each row's padding hangs into the gutter, so its picture starts on the title's edge.
          <ul aria-label="Saved frames" className="-mx-2 flex flex-col">
            {listing.items.map((item) => (
              <li key={item.itemId}>
                <button
                  type="button"
                  disabled={adding !== null}
                  onClick={() => {
                    void add(item);
                  }}
                  className={cn(
                    'flex w-full select-none items-center gap-3 px-2 py-1.5 text-left disabled:cursor-default',
                    adding === null && rowFill(false),
                    adding !== null && adding !== item.itemId && 'opacity-40',
                  )}
                >
                  <LibraryThumbnail itemId={item.itemId} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-body text-primary">
                      {adding === item.itemId ? `Adding ${item.name}…` : item.name}
                    </span>
                    <span className="truncate text-caption tabular-nums text-muted">
                      {[sizeLabel(item), origin(item)].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </DialogBody>
    </Dialog>
  );
}

/** The sidecar does the matching; the last answer stays on screen while the next is read. */
function useLibraryItems(query: string): { listing: Listing; retry: () => void } {
  const [listing, setListing] = useState<Listing>({ status: 'loading' });
  const [retries, setRetries] = useState(0);
  const trimmed = query.trim();
  useEffect(() => {
    let active = true;
    canvasClient.library.list(trimmed).then(
      (items) => {
        if (active) setListing({ status: 'listed', items, query: trimmed });
      },
      (error: unknown) => {
        if (active) setListing({ status: 'failed', message: canvasMessage(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [trimmed, retries]);
  const retry = () => {
    setListing({ status: 'loading' });
    setRetries((count) => count + 1);
  };
  return { listing, retry };
}

/**
 * The picture the item was saved with, read by item like a frame's capture. An
 * item saved before its frame was ever previewed has none, and says so.
 */
function LibraryThumbnail({ itemId }: { itemId: string }) {
  // Undefined until the read answers, so the tile stays quiet rather than
  // flashing "No preview" before the picture arrives.
  const [png, setPng] = useState<string | null>();
  useEffect(() => {
    let active = true;
    canvasClient.library.thumbnail(itemId).then(
      (read) => {
        if (active) setPng(read);
      },
      (error: unknown) => {
        if (active) setPng(null);
        console.error('A library thumbnail could not be read:', error);
      },
    );
    return () => {
      active = false;
    };
  }, [itemId]);
  return (
    <span className="flex h-10 w-16 shrink-0 items-center justify-center overflow-hidden rounded-md bg-elevated text-caption text-muted shadow-sm">
      {png ? (
        <img
          src={`data:image/png;base64,${png}`}
          alt=""
          draggable={false}
          className="h-full w-full object-cover"
        />
      ) : (
        png === null && (
          <>
            <StickyNote className="size-icon-md" />
            <span className="sr-only">No preview</span>
          </>
        )
      )}
    </span>
  );
}

function sizeLabel(item: LibraryItem): string {
  return `${String(Math.round(item.width))} × ${String(Math.round(item.height))}`;
}

function originLabel(
  item: LibraryItem,
  canvasId: string | null,
  summaries: CanvasSummary[],
): string {
  if (item.sourceCanvasId === canvasId) return 'From this canvas';
  const source = summaries.find((summary) => summary.canvasId === item.sourceCanvasId);
  return source ? `From ${source.name}` : 'From a deleted canvas';
}
