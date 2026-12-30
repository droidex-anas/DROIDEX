import { useId, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { BrowserViewportMode } from '@droidex/protocol';
import {
  releaseNativeBrowser,
  reserveNativeBrowser,
  setNativeBrowserShown,
  watchNativeBrowser,
  type NativeBrowserFrame,
} from './nativeBrowser';

// Each chat's browser page is a <webview> the Browser host mounts once at the
// app root. Moving a <webview> to another parent destroys its page, so the pane
// never owns one: it publishes a slot and the host lays the page over it.
//
// A page is awake only while the pane shows it, a screen in the chat pictures
// it, or an agent has work in flight on it; an agent can work in a page while the pane is closed or showing
// another chat. Otherwise the page is asleep: parked where Chromium stops its
// frames and throttles its timers, with its state kept. A page asleep for
// UNLOAD_AFTER_MS, or beyond MAX_LIVE_PAGES, is unloaded: its process goes and
// main keeps its URL to load again the next time the page is needed.

const MAX_LIVE_PAGES = 3;
const UNLOAD_AFTER_MS = 10 * 60_000;

export interface BrowserPage {
  browserSessionId: string;
  /** Carries the one-time token main issued for this page to attach with. */
  src: string;
  key: string;
}

interface BrowserSlot {
  browserSessionId: string;
  /** CSS anchor name of the pane's slot element. */
  anchor: string;
  /** The page's corners, as a CSS border radius. */
  radius: string;
  /** A standard-size page drawn at this scale; Fit pages fill the slot. */
  scale?: number;
  /** The slot is in a dialog, so the page draws over that. */
  inDialog: boolean;
}

export interface BrowserHostState {
  /** Mounted pages in creation order; never reordered. */
  pages: readonly BrowserPage[];
  slot: BrowserSlot | null;
  /** Sessions main has agent work in flight on, as main last reported. */
  working: Readonly<Record<string, true>>;
  /** Sessions a screen in the chat pictures, once for each screen. */
  watched: readonly string[];
  /** Sessions whose page crashed and has not loaded since, even with the pane closed. */
  crashed: Readonly<Record<string, true>>;
}

let state: BrowserHostState = { pages: [], slot: null, working: {}, watched: [], crashed: {} };
const listeners = new Set<() => void>();
const reserving = new Map<string, Promise<void>>();
const unloading = new Map<BrowserPage, Promise<void>>();
const lastUsed = new Map<string, number>();
const lastFrames = new Map<string, NativeBrowserFrame>();
const unloadTimers = new Map<string, ReturnType<typeof setTimeout>>();
let useCounter = 0;

function update(next: Partial<BrowserHostState>): void {
  state = { ...state, ...next };
  scheduleUnloads();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getBrowserHostState(): BrowserHostState {
  return state;
}

export function useBrowserHost(): BrowserHostState {
  return useSyncExternalStore(subscribe, getBrowserHostState, getBrowserHostState);
}

/**
 * Where a dialog that shows a page stands: before the pages, since a page can
 * only be anchored to what comes before it.
 */
export const PAGE_DIALOGS_ID = 'browser-page-dialogs';

function touch(browserSessionId: string): void {
  lastUsed.set(browserSessionId, ++useCounter);
}

/**
 * Mounts the session's page if it is not mounted yet. `savedUrl` and
 * `savedMode` are the page and the size the app last saw there, which main
 * takes up again after an app restart.
 */
function ensureBrowserPage(
  browserSessionId: string,
  savedUrl?: string,
  savedMode?: BrowserViewportMode,
): Promise<void> {
  touch(browserSessionId);
  const mounted = state.pages.find((page) => page.browserSessionId === browserSessionId);
  const release = mounted && unloading.get(mounted);
  if (mounted && !release) return Promise.resolve();
  const pending = reserving.get(browserSessionId);
  if (pending) return pending;
  const reservation = Promise.all([
    reserveNativeBrowser(browserSessionId, savedUrl, savedMode),
    release,
  ])
    .then(([{ src, generation }]) => {
      if (reserving.get(browserSessionId) !== reservation)
        throw new Error('The browser page was closed.');
      update({
        pages: [
          ...state.pages,
          { browserSessionId, src, key: `${browserSessionId}:${String(generation)}` },
        ],
      });
      unloadOverCap();
    })
    .finally(() => {
      if (reserving.get(browserSessionId) === reservation) reserving.delete(browserSessionId);
    });
  reserving.set(browserSessionId, reservation);
  return reservation;
}

/**
 * Main starts or finishes agent work on a session's page. The page stays
 * mounted and awake while any work is in flight; main waits for it to attach
 * and lifts its own throttling, so it renders even while the window is hidden.
 */
export function setBrowserPageWorking(
  browserSessionId: string,
  working: boolean,
  savedUrl?: string,
  savedMode?: BrowserViewportMode,
): void {
  if (browserSessionId in state.working !== working) {
    update({
      working: working
        ? { ...state.working, [browserSessionId]: true }
        : Object.fromEntries(
            Object.entries(state.working).filter(([id]) => id !== browserSessionId),
          ),
    });
  }
  if (working) void ensureBrowserPage(browserSessionId, savedUrl, savedMode).catch(() => undefined);
  else unloadOverCap();
}

/** Keeps a page awake and hands over its live picture until the returned function is called. */
export function watchBrowserPage(
  browserSessionId: string,
  onFrame: (frame: NativeBrowserFrame) => void,
  savedUrl?: string,
  savedMode?: BrowserViewportMode,
): () => void {
  update({ watched: [...state.watched, browserSessionId] });
  void ensureBrowserPage(browserSessionId, savedUrl, savedMode).catch(() => undefined);
  const stop = watchNativeBrowser(browserSessionId, (frame) => {
    lastFrames.set(browserSessionId, frame);
    onFrame(frame);
  });
  return () => {
    stop();
    update({ watched: state.watched.toSpliced(state.watched.indexOf(browserSessionId), 1) });
    unloadOverCap();
  };
}

/** The page's picture as it was last watched. */
export function lastBrowserFrame(browserSessionId: string): NativeBrowserFrame | undefined {
  return lastFrames.get(browserSessionId);
}

export function closeBrowserPage(browserSessionId: string): void {
  reserving.delete(browserSessionId);
  lastFrames.delete(browserSessionId);
  lastUsed.delete(browserSessionId);
  setBrowserPageCrashed(browserSessionId, false);
  if (state.slot?.browserSessionId === browserSessionId) setSlot(null);
  if (!state.pages.some((page) => page.browserSessionId === browserSessionId)) return;
  update({ pages: state.pages.filter((page) => page.browserSessionId !== browserSessionId) });
}

/** Mounts a page anew after main let go of its guest, once something needs it. */
export function remountBrowserPage(browserSessionId: string): void {
  reserving.delete(browserSessionId);
  lastFrames.delete(browserSessionId);
  setBrowserPageCrashed(browserSessionId, false);
  update({ pages: state.pages.filter((page) => page.browserSessionId !== browserSessionId) });
  if (isBrowserPageAwake(state, browserSessionId))
    void ensureBrowserPage(browserSessionId).catch(() => undefined);
}

export function setBrowserPageCrashed(browserSessionId: string, crashed: boolean): void {
  if (browserSessionId in state.crashed === crashed) return;
  update({
    crashed: crashed
      ? { ...state.crashed, [browserSessionId]: true }
      : Object.fromEntries(Object.entries(state.crashed).filter(([id]) => id !== browserSessionId)),
  });
}

export function useBrowserPageCrashed(browserSessionId: string | undefined): boolean {
  const crashed = () => browserSessionId !== undefined && browserSessionId in state.crashed;
  return useSyncExternalStore(subscribe, crashed, crashed);
}

export function isBrowserPageAwake(host: BrowserHostState, browserSessionId: string): boolean {
  return (
    host.slot?.browserSessionId === browserSessionId ||
    browserSessionId in host.working ||
    host.watched.includes(browserSessionId)
  );
}

function unloadPages(browserSessionIds: Set<string>): void {
  if (browserSessionIds.size === 0) return;
  for (const page of state.pages) {
    if (!browserSessionIds.has(page.browserSessionId) || unloading.has(page)) continue;
    lastUsed.delete(page.browserSessionId);
    // Keep the webview mounted until main has released its simulated focus.
    const released = releaseNativeBrowser(page.browserSessionId)
      .catch(() => undefined)
      .finally(() => {
        unloading.delete(page);
        if (state.pages.includes(page))
          update({ pages: state.pages.filter((candidate) => candidate !== page) });
      });
    unloading.set(page, released);
  }
}

// Over the cap, the least recently used sleeping pages are unloaded first. An
// awake page is never unloaded, so the cap can be exceeded while all are awake.
function unloadOverCap(): void {
  const live = state.pages.filter((page) => !unloading.has(page));
  const excess = live.length - MAX_LIVE_PAGES;
  if (excess <= 0) return;
  const asleep = live
    .filter((page) => !isBrowserPageAwake(state, page.browserSessionId))
    .sort(
      (a, b) => (lastUsed.get(a.browserSessionId) ?? 0) - (lastUsed.get(b.browserSessionId) ?? 0),
    );
  unloadPages(new Set(asleep.slice(0, excess).map((page) => page.browserSessionId)));
}

function scheduleUnloads(): void {
  for (const [browserSessionId, timer] of unloadTimers) {
    const mounted = state.pages.some((page) => page.browserSessionId === browserSessionId);
    if (mounted && !isBrowserPageAwake(state, browserSessionId)) continue;
    clearTimeout(timer);
    unloadTimers.delete(browserSessionId);
  }
  for (const { browserSessionId } of state.pages) {
    if (isBrowserPageAwake(state, browserSessionId) || unloadTimers.has(browserSessionId)) continue;
    unloadTimers.set(
      browserSessionId,
      setTimeout(() => {
        unloadTimers.delete(browserSessionId);
        if (!isBrowserPageAwake(state, browserSessionId)) unloadPages(new Set([browserSessionId]));
      }, UNLOAD_AFTER_MS),
    );
  }
}

function setSlot(slot: BrowserSlot | null): void {
  const previous = state.slot?.browserSessionId;
  update({ slot });
  const next = slot?.browserSessionId;
  if (previous === next) return;
  if (previous) void setNativeBrowserShown(previous, false).catch(() => undefined);
  if (next) void setNativeBrowserShown(next, true).catch(() => undefined);
  unloadOverCap();
}

/**
 * Shows the session's page over the calling element while it is mounted and
 * not hidden. Returns the CSS anchor name the element must carry.
 */
export function useBrowserSlot(
  browserSessionId: string | undefined,
  {
    hidden,
    radius,
    scale,
    inDialog,
    url,
    viewportMode,
  }: {
    hidden: boolean;
    radius: string;
    scale?: number;
    inDialog: boolean;
    url: string;
    viewportMode: BrowserViewportMode;
  },
): string {
  const anchor = `--browser-slot-${useId().replace(/[^\w-]/g, '')}`;
  const latest = useRef({ radius, scale, url, viewportMode });
  latest.current = { radius, scale, url, viewportMode };
  useLayoutEffect(() => {
    if (!browserSessionId || hidden) return;
    void ensureBrowserPage(browserSessionId, latest.current.url, latest.current.viewportMode).catch(
      () => undefined,
    );
    const { radius: corners, scale: drawnAt } = latest.current;
    setSlot({ browserSessionId, anchor, radius: corners, scale: drawnAt, inDialog });
    return () => {
      if (state.slot?.anchor === anchor) setSlot(null);
    };
  }, [anchor, browserSessionId, hidden, inDialog]);
  // Corners and scale follow the pane in place; withdrawing the slot would put
  // the page to sleep for a frame.
  useLayoutEffect(() => {
    const slot = state.slot;
    if (slot?.anchor === anchor && (slot.radius !== radius || slot.scale !== scale))
      update({ slot: { ...slot, radius, scale } });
  }, [anchor, radius, scale]);
  return anchor;
}
