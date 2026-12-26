import { desktopApi, isDesktop, isRemoteClient } from './desktop';
import type { NativeBrowserChord } from './shortcuts';
import type {
  AgentCursorLook,
  BrowserBox,
  BrowserViewportMode,
  DesignAnchor,
  DesignAnchorDetail,
  DesignSelectionScreenshot,
  DesignStrokePoint,
} from '@droidex/protocol';

export interface NativeBrowserSelection {
  browserSessionId?: string;
  anchor: DesignAnchor;
  detail?: DesignAnchorDetail;
  url: string;
  title?: string;
  scroll?: { x: number; y: number };
  screenshot?: DesignSelectionScreenshot;
  strokes?: DesignStrokePoint[][];
}

export interface NativeBrowserLoaded {
  browserSessionId?: string;
  url: string;
  canGoBack?: boolean;
  canGoForward?: boolean;
}

export interface NativeBrowserLoadFailed {
  browserSessionId?: string;
  url: string;
  error?: string;
  crashed?: boolean;
}

/**
 * What a page in design mode reports: a pick, its crop once taken (none when
 * it could not be taken safely), a mark taken away, where its marks are after
 * a scroll (none for one off the page), or a key for the app.
 */
export type NativeBrowserDesignEvent = { browserSessionId?: string } & (
  | { type: 'select'; selection: NativeBrowserSelection; pick: number }
  | { type: 'shot'; pick: number; screenshot?: DesignSelectionScreenshot }
  | { type: 'unselect'; id: string }
  | { type: 'boxes'; boxes: { id: string; box: BrowserBox | null }[] }
  | { type: 'key'; key: 'draw' | 'escape' }
);

/** The colours and font the page's design overlay is drawn with, from the app's tokens. */
export interface DesignOverlayTheme {
  accent: string;
  onAccent: string;
  surface: string;
  text: string;
  muted: string;
  border: string;
  shadow: string;
  font: string;
}

export interface NativeBrowserDesignState {
  designMode: boolean;
  pencilMode: boolean;
  /** How large the pane draws the page, so the overlay keeps its size on screen. */
  scale: number;
  marks: { id: string; number: number }[];
  theme: DesignOverlayTheme;
}

/** A key press the desktop host took from a browser page because it matched an app chord. */
export type NativeBrowserKeyPress = Required<
  Pick<KeyboardEventInit, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat'>
>;

/** Where an agent's cursor goes, in the page's own CSS pixels. */
export interface NativeBrowserAgentPoint {
  browserSessionId: string;
  look?: AgentCursorLook;
  x: number;
  y: number;
}

/** What the agent's cursor does once it is there: a press, or a field filled. */
export interface NativeBrowserAgentTouch {
  browserSessionId: string;
  x: number;
  y: number;
  /** The element it acts on, unless the agent gave a bare point. */
  box?: BrowserBox;
  isPress: boolean;
}

/** An agent's mouse press on a page is about to go out, or is done. */
export interface NativeBrowserAgentPress {
  browserSessionId: string;
  /** When the press began, in epoch milliseconds. */
  pressedAt: number;
  done: boolean;
}

/** One frame of a page's live picture. */
export interface NativeBrowserFrame {
  browserSessionId: string;
  /** JPEG bytes. */
  image: Uint8Array<ArrayBuffer>;
  /** The page's own size in CSS pixels. */
  width: number;
  height: number;
}

/** Main is running agent work on the session's page, or has finished it. */
export interface NativeBrowserWorking {
  browserSessionId: string;
  working: boolean;
}

/** Browser pages are views in the laptop's own window, so a Remote browser cannot show them. */
export const hasNativeBrowser = () => isDesktop() && !isRemoteClient();

function requireNativeBrowserApi() {
  const api = window.droidex;
  if (!api) throw new TypeError('Native browser requires the desktop bridge.');
  return api;
}

// Main issues the one-time token a page's <webview> must carry to attach.
export async function reserveNativeBrowser(
  browserSessionId: string,
  savedUrl?: string,
  savedMode?: BrowserViewportMode,
): Promise<{ src: string; generation: number }> {
  return requireNativeBrowserApi().nativeBrowserReserve(browserSessionId, savedUrl, savedMode);
}

export async function releaseNativeBrowser(browserSessionId: string): Promise<void> {
  await requireNativeBrowserApi().nativeBrowserRelease(browserSessionId);
}

/** Sessions main has agent work in flight on, for a host that just mounted. */
export async function listWorkingNativeBrowsers(): Promise<string[]> {
  return (await window.droidex?.nativeBrowserWorkingSessions()) ?? [];
}

export async function setNativeBrowserShown(
  browserSessionId: string,
  shown: boolean,
): Promise<void> {
  await requireNativeBrowserApi().nativeBrowserShown(browserSessionId, shown);
}

export async function goBackNativeBrowser(browserSessionId: string): Promise<boolean> {
  const api = desktopApi();
  if (!api) return false;
  return api.nativeBrowserGoBack(browserSessionId);
}

export async function goForwardNativeBrowser(browserSessionId: string): Promise<boolean> {
  const api = desktopApi();
  if (!api) return false;
  return api.nativeBrowserGoForward(browserSessionId);
}

export async function setNativeBrowserDesignState(
  browserSessionId: string,
  state: NativeBrowserDesignState,
): Promise<void> {
  const api = desktopApi();
  if (!api) return;
  await api.nativeBrowserSetDesignState(browserSessionId, state);
}

export function onNativeBrowserDesignEvent(
  handler: (event: NativeBrowserDesignEvent) => void,
): () => void {
  const api = desktopApi();
  if (!api) return () => undefined;
  return api.onNativeBrowserDesignEvent(handler);
}

export function onNativeBrowserLoaded(handler: (event: NativeBrowserLoaded) => void): () => void {
  const api = desktopApi();
  if (!api) return () => undefined;
  return api.onNativeBrowserLoaded(handler);
}

export function onNativeBrowserLoadFailed(
  handler: (event: NativeBrowserLoadFailed) => void,
): () => void {
  const api = desktopApi();
  if (!api) return () => undefined;
  return api.onNativeBrowserLoadFailed(handler);
}

/**
 * Has the desktop host take `chords` from a focused browser page, whose key
 * presses never reach this window, and hand each press to `onPress`.
 */
export function forwardNativeBrowserShortcuts(
  chords: NativeBrowserChord[],
  onPress: (press: NativeBrowserKeyPress) => void,
): () => void {
  const desktop = window.droidex;
  if (!desktop) return () => undefined;
  const setHostChords = (next: NativeBrowserChord[]) => {
    desktop.nativeBrowserSetShortcuts(next).catch((error: unknown) => {
      console.error('[nativeBrowser] the host did not take the browser shortcuts:', error);
    });
  };
  setHostChords(chords);
  const stopListening = desktop.onNativeBrowserShortcut(onPress);
  return () => {
    stopListening();
    // Otherwise the host keeps taking these presses from the page with no one to hand them to.
    setHostChords([]);
  };
}

export function onNativeBrowserWorking(handler: (event: NativeBrowserWorking) => void): () => void {
  const api = desktopApi();
  if (!api) return () => undefined;
  return api.onNativeBrowserWorking(handler);
}

export function onNativeBrowserAgentPoint(
  handler: (event: NativeBrowserAgentPoint) => void,
): () => void {
  return window.droidex?.onNativeBrowserAgentPoint(handler) ?? (() => undefined);
}

export function onNativeBrowserAgentTouch(
  handler: (event: NativeBrowserAgentTouch) => void,
): () => void {
  return window.droidex?.onNativeBrowserAgentTouch(handler) ?? (() => undefined);
}

export function onNativeBrowserAgentPress(
  handler: (event: NativeBrowserAgentPress) => void,
): () => void {
  return window.droidex?.onNativeBrowserAgentPress(handler) ?? (() => undefined);
}

// How many previews are watching each page: main is told when the first one
// starts and when the last one stops.
const watchers = new Map<string, number>();

/** Receives a page's live picture until the returned function is called. */
export function watchNativeBrowser(
  browserSessionId: string,
  handler: (frame: NativeBrowserFrame) => void,
): () => void {
  const api = window.droidex;
  if (!api) return () => undefined;
  const count = watchers.get(browserSessionId) ?? 0;
  watchers.set(browserSessionId, count + 1);
  if (count === 0) void api.nativeBrowserWatch(browserSessionId, true);
  const unsubscribe = api.onNativeBrowserFrame((frame) => {
    if (frame.browserSessionId === browserSessionId) handler(frame);
  });
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    const left = (watchers.get(browserSessionId) ?? 1) - 1;
    if (left > 0) {
      watchers.set(browserSessionId, left);
      return;
    }
    watchers.delete(browserSessionId);
    void api.nativeBrowserWatch(browserSessionId, false);
  };
}

export function onNativeBrowserClosed(
  handler: (event: { browserSessionId: string }) => void,
): () => void {
  const api = desktopApi();
  if (!api) return () => undefined;
  return api.onNativeBrowserClosed(handler);
}

/** Tells main of the pages saved from the last run, so one from before profiles stays on the first. */
export async function keepBrowserProfiles(pages: string[]): Promise<void> {
  if (!isRemoteClient()) await desktopApi()?.signIns?.keepPages({ pages });
}
