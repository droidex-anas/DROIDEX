import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { BrowserAgentCursor } from './BrowserAgentCursor';
import {
  closeBrowserPage,
  isBrowserPageAwake,
  PAGE_DIALOGS_ID,
  setBrowserPageCrashed,
  setBrowserPageWorking,
  useBrowserHost,
  type BrowserHostState,
  type BrowserPage,
} from '../../lib/browserHost';
import { addDesignReference } from '../../lib/commands';
import { cn } from '../ui/cn';
import {
  addDesignMark,
  attachDesignShot,
  designReferenceFor,
  dropDesignMarks,
  expectDesignShot,
  removeDesignMark,
  settleDesignShot,
} from './designMarks';
import {
  listWorkingNativeBrowsers,
  onNativeBrowserAgentPress,
  onNativeBrowserClosed,
  onNativeBrowserDesignEvent,
  onNativeBrowserLoadFailed,
  onNativeBrowserLoaded,
  onNativeBrowserWorking,
} from '../../lib/nativeBrowser';
import { browserSignIns } from '../../lib/signIns';

type Placement = 'shown' | 'working' | 'asleep';

interface PageSize {
  width: number;
  height: number;
}

const DEFAULT_PAGE_SIZE: PageSize = { width: 1280, height: 800 };

/**
 * The Browser host layer: every live chat browser page, mounted once at the
 * app root and never moved (see lib/browserHost.ts).
 */
export function BrowserHost() {
  const host = useBrowserHost();
  const dispatch = useStoreDispatch();
  const browsers = useStoreSelector((state) => state.browsers);
  const browsersRef = useRef(browsers);
  browsersRef.current = browsers;
  const sizes = useMemo(() => {
    const bySession = new Map<string, PageSize>();
    for (const browser of Object.values(browsers))
      bySession.set(browser.browserSessionId, browser.viewport);
    return bySession;
  }, [browsers]);

  // Sent once, with the pages saved from the last time the app ran.
  useEffect(() => {
    const pages = Object.values(browsersRef.current).map((browser) => browser.browserSessionId);
    browserSignIns()
      ?.keepPages({ pages })
      .catch((error: unknown) => {
        console.error('Keeping the pages on their profiles failed:', error);
      });
  }, []);

  // Marks picked in a browser go when it closes. Marks a queued prompt brings
  // back to the composer after that stay: they are its own snapshots.
  const shownBrowsers = useRef(browsers);
  useEffect(() => {
    for (const appSessionId of Object.keys(shownBrowsers.current))
      if (!(appSessionId in browsers)) dropDesignMarks(appSessionId);
    shownBrowsers.current = browsers;
  }, [browsers]);

  // Pages work, navigate and crash while the pane is closed too, so all of it
  // is followed here rather than by the pane. A pick is the chat's whose page
  // it came from, even once another chat is shown.
  useEffect(() => {
    const appSessionIdFor = (browserSessionId: string) =>
      Object.keys(browsersRef.current).find(
        (key) => browsersRef.current[key].browserSessionId === browserSessionId,
      );
    const setWorking = (browserSessionId: string, working: boolean) => {
      const appSessionId = appSessionIdFor(browserSessionId);
      const saved = appSessionId ? browsersRef.current[appSessionId] : undefined;
      setBrowserPageWorking(browserSessionId, working, saved?.url, saved?.viewportMode);
    };
    const heard = new Set<string>();
    // Picks waiting on their crop, by main's number for the pick.
    const awaitingShot = new Map<number, { appSessionId: string; id: string }>();
    const subscriptions = [
      onNativeBrowserWorking(({ browserSessionId, working }) => {
        heard.add(browserSessionId);
        setWorking(browserSessionId, working);
      }),
      onNativeBrowserClosed(({ browserSessionId }) => {
        closeBrowserPage(browserSessionId);
      }),
      onNativeBrowserDesignEvent((event) => {
        if (event.type === 'shot') {
          // A crop that comes after its mark was taken away or picked again is dropped.
          const waiting = awaitingShot.get(event.pick);
          awaitingShot.delete(event.pick);
          if (waiting) settleDesignShot(waiting.id, event.screenshot);
          const shot =
            waiting &&
            event.screenshot &&
            attachDesignShot(waiting.appSessionId, waiting.id, event.screenshot);
          if (waiting && shot) addDesignReference(waiting.appSessionId, shot);
          return;
        }
        const appSessionId = event.browserSessionId && appSessionIdFor(event.browserSessionId);
        if (!appSessionId) return;
        if (event.type === 'select') {
          const viewport = browsersRef.current[appSessionId].viewport;
          const mark = addDesignMark(appSessionId, designReferenceFor(event.selection, viewport));
          addDesignReference(appSessionId, mark);
          awaitingShot.set(event.pick, { appSessionId, id: mark.id });
          expectDesignShot(mark.id);
        } else if (event.type === 'unselect') removeDesignMark(appSessionId, event.id);
      }),
      onNativeBrowserLoadFailed((failure) => {
        if (failure.crashed && failure.browserSessionId)
          setBrowserPageCrashed(failure.browserSessionId, true);
      }),
      onNativeBrowserLoaded((event) => {
        const { browserSessionId } = event;
        if (!browserSessionId) return;
        setBrowserPageCrashed(browserSessionId, false);
        const appSessionId = appSessionIdFor(browserSessionId);
        if (appSessionId)
          dispatch({ type: 'BROWSER_NAVIGATED', appSessionId, ...event, browserSessionId });
      }),
    ];
    // Work main started before this host mounted (an app reload mid-request).
    // An event heard meanwhile is newer than this answer.
    void listWorkingNativeBrowsers()
      .then((ids) => {
        for (const browserSessionId of ids)
          if (!heard.has(browserSessionId)) setWorking(browserSessionId, true);
      })
      .catch(() => undefined);
    return () => {
      for (const unsubscribe of subscriptions) unsubscribe();
    };
  }, [dispatch]);

  return (
    <div className="contents">
      <div id={PAGE_DIALOGS_ID} />
      {host.pages.map((page) => {
        const slot = host.slot?.browserSessionId === page.browserSessionId ? host.slot : null;
        return (
          <BrowserPageFrame
            key={page.key}
            page={page}
            placement={placementOf(host, page.browserSessionId)}
            anchor={slot?.anchor}
            radius={slot?.radius ?? '0'}
            scale={slot?.scale}
            inDialog={slot?.inDialog ?? false}
            size={sizes.get(page.browserSessionId) ?? DEFAULT_PAGE_SIZE}
          />
        );
      })}
    </div>
  );
}

function BrowserPageFrame({
  page,
  placement,
  anchor,
  radius,
  scale,
  inDialog,
  size,
}: {
  page: BrowserPage;
  placement: Placement;
  anchor?: string;
  radius: string;
  scale?: number;
  inDialog: boolean;
  size: PageSize;
}) {
  const dispatch = useStoreDispatch();
  const webviewRef = useRef<HTMLWebViewElement>(null);
  const shown = placement === 'shown';
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const webview = webviewRef.current;
    if (!webview) return;
    // A page with no title of its own is announced under its address.
    const onTitle = (event: Event) => {
      const { title, explicitSet } = event as Event & { title: string; explicitSet: boolean };
      dispatch({
        type: 'BROWSER_TITLED',
        browserSessionId: page.browserSessionId,
        title: explicitSet ? title : undefined,
      });
    };
    // The blank page it is set up on is not the page.
    const onReady = () => {
      const { getURL } = webview as HTMLWebViewElement & { getURL: () => string };
      if (!getURL.call(webview).startsWith('about:blank')) setReady(true);
    };
    webview.addEventListener('page-title-updated', onTitle);
    webview.addEventListener('dom-ready', onReady);
    return () => {
      webview.removeEventListener('page-title-updated', onTitle);
      webview.removeEventListener('dom-ready', onReady);
    };
  }, [dispatch, page.browserSessionId]);

  useEffect(() => {
    // A page leaving the pane must not keep the keyboard.
    const webview = webviewRef.current;
    if (!shown && webview && document.activeElement === webview) webview.blur();
  }, [shown]);

  useEffect(() => {
    const webview = webviewRef.current;
    if (!webview) return;
    // An agent's press takes the keyboard into the page, away from wherever the
    // user was typing. The page gets no focus event, so the user's element
    // losing focus after the press began is what tells it from the user's own
    // click into the page. The window blurs as the page takes the keyboard,
    // which hands it back before the next key; the press being done is the
    // backstop for when that news came first.
    let userLeft: { element: HTMLElement; at: number } | null = null;
    let pressedAt: number | null = null;
    let blurTimer: ReturnType<typeof setTimeout> | undefined;
    const returnKeyboard = () => {
      if (pressedAt === null || document.hasFocus()) return;
      if (!userLeft || userLeft.at < pressedAt) return;
      const { element } = userLeft;
      // The user's element can still be the active one while the keys go to
      // the page; focusing it again does nothing until both let go.
      webview.blur();
      element.blur();
      if (element.isConnected) element.focus({ preventScroll: true });
    };
    const onFocusOut = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && event.target !== webview)
        userLeft = { element: event.target, at: Date.now() };
    };
    // Focus given back while the window is still blurring does not stick.
    const onWindowBlur = () => {
      clearTimeout(blurTimer);
      blurTimer = setTimeout(returnKeyboard);
    };
    document.addEventListener('focusout', onFocusOut, true);
    window.addEventListener('blur', onWindowBlur);
    const stopListening = onNativeBrowserAgentPress((press) => {
      if (press.browserSessionId !== page.browserSessionId) return;
      pressedAt = press.pressedAt;
      returnKeyboard();
      if (press.done) pressedAt = null;
    });
    return () => {
      document.removeEventListener('focusout', onFocusOut, true);
      window.removeEventListener('blur', onWindowBlur);
      clearTimeout(blurTimer);
      stopListening();
    };
  }, [page.browserSessionId]);

  return (
    <div
      // eslint-disable-next-line design-policy/design-tokens -- web page canvas: pages paint on white unless they set their own background
      className={cn('bg-white', inDialog && 'browser-page-in-dialog')}
      style={frameStyle(placement, anchor, radius, inDialog)}
      aria-hidden={!shown}
    >
      <webview
        ref={webviewRef}
        src={page.src}
        tabIndex={shown ? undefined : -1}
        style={shown && scale === undefined ? FILL : pageStyle(size, shown ? scale : undefined)}
      />
      {/* The pane's own tone until the page has something to show, so opening
          one never flashes white. */}
      <div
        className={`pointer-events-none absolute inset-0 bg-bg transition-opacity duration-200 motion-reduce:transition-none ${ready ? 'opacity-0' : ''}`}
      />
      <BrowserAgentCursor
        browserSessionId={page.browserSessionId}
        scale={scale ?? 1}
        shown={shown}
      />
    </div>
  );
}

function placementOf(host: BrowserHostState, browserSessionId: string): Placement {
  if (host.slot?.browserSessionId === browserSessionId) return 'shown';
  return isBrowserPageAwake(host, browserSessionId) ? 'working' : 'asleep';
}

const FILL: CSSProperties = { width: '100%', height: '100%' };

// A page at its own CSS size; in the pane, a standard size is drawn scaled
// down into the slot, so it lays out as the agent sees it.
function pageStyle(size: PageSize, scale?: number): CSSProperties {
  return {
    width: size.width,
    height: size.height,
    transform: scale === undefined || scale === 1 ? undefined : `scale(${String(scale)})`,
    transformOrigin: '0 0',
  };
}

function frameStyle(
  placement: Placement,
  anchor: string | undefined,
  radius: string,
  inDialog: boolean,
) {
  if (placement === 'shown' && anchor) {
    // Anchored to the pane's slot, so the page follows the pane's layout with
    // no measuring. The page is pane content: anything the app stacks (menus,
    // the expanded composer, dialogs) draws over it. A dialog's own page is
    // over that dialog, and under toasts and tooltips.
    return {
      position: 'fixed',
      zIndex: inDialog ? 1101 : 1,
      positionAnchor: anchor,
      positionVisibility: 'always',
      top: 'anchor(top)',
      left: 'anchor(left)',
      width: 'anchor-size(width)',
      height: 'anchor-size(height)',
      overflow: 'hidden',
      borderRadius: radius,
    } satisfies CSSProperties;
  }
  // Parked in a 1x1 clip at the window's top-left corner, which the window's
  // rounded edge masks. A working page keeps rendering at full rate there and
  // its captures work; `visibility: hidden` stops a sleeping page's frames.
  // `position-visibility: always` everywhere: by default a box whose anchor
  // goes away is hidden, and Chromium keeps it hidden once the pane's slot
  // unmounts, so a parked page would never paint (or capture) again.
  return {
    position: 'fixed',
    top: 0,
    left: 0,
    width: 1,
    height: 1,
    overflow: 'hidden',
    pointerEvents: 'none',
    positionVisibility: 'always',
    visibility: placement === 'asleep' ? 'hidden' : undefined,
  } satisfies CSSProperties;
}
