// The picture each canvas's card shows on the Design home: its first working
// frame, captured while its board is open. The sidecar keeps it across runs;
// this window reads each cover once and swaps in any newer one it saves.

import { useEffect, useSyncExternalStore } from 'react';
import { canvasClient } from './canvasClient';
import { onCanvasImageCaptured } from './captureCanvasImage';
import { frameTile } from './frameTile';
import type { CanvasFrame, RevisionRef } from '@droidex/protocol';

/** About twice a card's width on the home, so a cover stays sharp on a Retina screen. */
const COVER_WIDTH_PX = 480;

/** Few at a time, because the client refuses requests past the number it can have waiting. */
const MAX_COVER_READS = 4;

// A data URL per canvas, or null once its read found none or failed.
const covers = new Map<string, string | null>();
// A failed cover is read again by the next card to show it.
const failed = new Set<string>();
const wanted = new Set<string>();
const waiting: string[] = [];
let reads = 0;
const listeners = new Set<() => void>();

function show(canvasId: string, png: string | null): void {
  covers.set(canvasId, png === null ? null : `data:image/png;base64,${png}`);
  for (const listener of listeners) listener();
}

function readNextCover(): void {
  if (reads === MAX_COVER_READS) return;
  const canvasId = waiting.shift();
  if (canvasId === undefined) return;
  reads += 1;
  failed.delete(canvasId);
  canvasClient
    .readCover(canvasId)
    .then(
      (png) => {
        // A board may have saved a newer cover while this was read.
        if (!covers.get(canvasId)) show(canvasId, png);
      },
      (error: unknown) => {
        console.error('A canvas cover could not be read:', error);
        failed.add(canvasId);
        if (!covers.has(canvasId)) show(canvasId, null);
      },
    )
    .finally(() => {
      wanted.delete(canvasId);
      reads -= 1;
      readNextCover();
    });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The cover's URL: undefined while it is read, null when the canvas has none yet. */
export function useCanvasCover(canvasId: string): string | null | undefined {
  const cover = useSyncExternalStore(subscribe, () => covers.get(canvasId));
  useEffect(() => {
    if ((covers.has(canvasId) && !failed.has(canvasId)) || wanted.has(canvasId)) return;
    wanted.add(canvasId);
    waiting.push(canvasId);
    readNextCover();
  }, [canvasId]);
  return cover;
}

/** Each new capture of the board's first working frame becomes the canvas's cover. */
export function useCoverCapture(canvasId: string, frames: readonly CanvasFrame[]): void {
  const cover = coverRevision(frames);
  const designId = cover?.designId;
  const revisionId = cover?.revisionId;
  useEffect(() => {
    if (designId === undefined || revisionId === undefined) return;
    const ref = { designId, revisionId };
    return onCanvasImageCaptured(canvasId, ref, () => {
      saveCover(canvasId, ref).catch((error: unknown) => {
        console.error('A canvas cover could not be saved:', error);
      });
    });
  }, [canvasId, designId, revisionId]);
}

/** The frame a canvas's cover pictures: its first working one. */
export function coverRevision(frames: readonly CanvasFrame[]): RevisionRef | null {
  for (const { designId, build } of frames)
    if (build.status === 'ready') return { designId, revisionId: build.revisionId };
  return null;
}

async function saveCover(canvasId: string, ref: RevisionRef): Promise<void> {
  const png = await frameTile(canvasId, ref, COVER_WIDTH_PX);
  if (png === null) return;
  await canvasClient.saveCover(canvasId, png);
  show(canvasId, png);
}
