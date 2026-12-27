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

type OpenFiles = (opened: OpenedFiles) => void;
let host: OpenFiles | null = null;

/** The app's root says where opened files go. */
export function onOpenFiles(open: OpenFiles): () => void {
  host = open;
  return () => {
    if (host === open) host = null;
  };
}

/** Opens pictures over the page, or a file beside the chat where there is one. */
export function openFiles(files: FilesToOpen): void {
  host?.({ ...files, opening: nextOpening() });
}
