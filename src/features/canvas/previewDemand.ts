// Frames an agent asked to see that hold no live preview. A capture can only
// read a mounted preview, so the board mounts each frame named here beside its
// four on-screen slots until the capture that asked for it has answered.

import { useSyncExternalStore } from 'react';

const NO_DEMANDS: readonly string[] = [];
const demands = new Map<string, readonly string[]>();
const listeners = new Set<() => void>();

function publish(canvasId: string, designIds: readonly string[]): void {
  if (designIds.length === 0) demands.delete(canvasId);
  else demands.set(canvasId, designIds);
  for (const listener of listeners) listener();
}

/** Asks the board to mount that frame's preview; the call returned withdraws the ask. */
export function demandPreview(canvasId: string, designId: string): () => void {
  publish(canvasId, [...(demands.get(canvasId) ?? NO_DEMANDS), designId]);
  let withdrawn = false;
  return () => {
    if (withdrawn) return;
    withdrawn = true;
    const held = [...(demands.get(canvasId) ?? NO_DEMANDS)];
    held.splice(held.indexOf(designId), 1);
    publish(canvasId, held);
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The frames of that canvas an agent is waiting to see, oldest ask first. */
export function demandedPreviews(canvasId: string): readonly string[] {
  return demands.get(canvasId) ?? NO_DEMANDS;
}

export function useDemandedPreviews(canvasId: string): readonly string[] {
  const read = () => demandedPreviews(canvasId);
  return useSyncExternalStore(subscribe, read, read);
}
