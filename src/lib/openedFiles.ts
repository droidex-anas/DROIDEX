import { useSyncExternalStore } from 'react';

/** A picture opened from a chat. */
export interface OpenedImage {
  /** The path or URL the chat names it by. */
  reference: string;
  src: string;
  /** What its author called it, when that says more than its file's name. */
  label?: string;
}

/** One file, or pictures to step through. */
export type FilesToOpen =
  | { kind: 'file'; path: string; name: string }
  | { kind: 'images'; images: OpenedImage[]; index: number };

/** What the File tab shows. Opening the same thing again is a new `opening`, read afresh. */
export type OpenedFiles = FilesToOpen & { opening: number };

let lastOpening = 0;
let focusedOpening = 0;

export function nextOpening(): number {
  lastOpening += 1;
  return lastOpening;
}

/** False once the user has opened something else, which a slower one must not replace. */
export function isLatestOpening(opening: number): boolean {
  return opening === lastOpening;
}

/** True once per opening: coming back to its tab later leaves the focus where it is. */
export function claimOpeningFocus(opening: number): boolean {
  if (opening <= focusedOpening) return false;
  focusedOpening = opening;
  return true;
}

let overPage: OpenedFiles | null = null;
const listeners = new Set<() => void>();

/** Shows files over the page, for where there is no side panel; null closes them. */
export function showOverPage(opened: OpenedFiles | null): void {
  overPage = opened;
  for (const listener of listeners) listener();
}

export function useOverPageFiles(): OpenedFiles | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => overPage,
    () => null,
  );
}
