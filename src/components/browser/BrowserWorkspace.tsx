import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useIsPresent } from 'framer-motion';
import { Globe } from '@droidex/icons';
import { isDesignModeOpen } from '../../hooks/designModeState';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { openBrowser, reloadBrowser, resizeBrowserViewport } from '../../lib/commands';
import type { BrowserViewportMode } from '@droidex/protocol';
import {
  normalizeUrl,
  pageLayout,
  sameViewport,
  viewportForMode,
  viewportFromFrame,
} from './browserViewport';
import { EmptyState } from '../ui/EmptyState';
import { Notice } from '../ui/Notice';
import { PasskeyNote } from './PasskeyNote';
import { ImportSignInsButton } from '../../features/sign-ins/ImportSignInsButton';
import { ProfileMenu } from '../../features/sign-ins/ProfileMenu';
import { NativeBrowserSurface } from './NativeBrowserSurface';
import { ViewportMenu } from './ViewportMenu';
import {
  goBackNativeBrowser,
  goForwardNativeBrowser,
  hasNativeBrowser,
  type NativeBrowserLoadFailed,
  onNativeBrowserDesignEvent,
} from '../../lib/nativeBrowser';
import { BrowserToolbar } from './BrowserToolbar';
import { DesignModePill } from './DesignModePill';
import { DesignQuickPrompt, useDesignQuickPrompt, type MarkEvent } from './DesignQuickPrompt';
import { useDesignMarks } from './designMarks';
import { browserKeyForSession } from '../../lib/browserSessionIdentity';
import { setBrowserPageCrashed, useBrowserPageCrashed } from '../../lib/browserHost';
import {
  DEFAULT_BROWSER_URL,
  browserAddressValue,
  isLocalBrowserUrl,
  isSelfBrowserUrl,
  safeBrowserUrl,
} from './browserUrlSafety';
import { shouldResetBrowserLoading } from './browserLoading';
import { useElementSize } from './useElementSize';
import { isEditTool } from '../../lib/diff';

// In full screen the chat's composer floats over the bottom of the page, with
// a row of small things just above it; a standard size is fitted into the room
// left over, while Fit fills the whole area and scrolls under them.
const OVER_PAGE_ROOM = 'calc(var(--composer-height, 0px) + 44px)';

// The last edit each browser was reloaded for. A page outlives this pane, so
// reopening the pane must not reload it again and lose what was typed into it.
const reloadedForEdit = new Map<string, number>();

export default function BrowserWorkspace({
  expanded = false,
  activity,
  onToggleExpanded,
}: {
  expanded?: boolean;
  // Shown over the page, just above the composer, in full screen.
  activity?: ReactNode;
  onToggleExpanded?: () => void;
}) {
  const dispatch = useStoreDispatch();
  const state = useStoreSelector(
    (current) => ({
      activeAppSessionId: current.activeAppSessionId,
      activeSession: current.activeAppSessionId
        ? current.sessions[current.activeAppSessionId]
        : undefined,
      browserErrors: current.browserErrors,
      connected: current.connection === 'connected',
      browserGlobalError: current.browserGlobalError,
      browsers: current.browsers,
      designModes: current.designModes,
    }),
    shallowEqual,
  );
  const requestedChatId = state.activeAppSessionId ?? undefined;
  const activeSession = state.activeSession;
  const browserKey = browserKeyForSession(activeSession);
  const browser = browserKey ? state.browsers[browserKey] : undefined;
  const browserError = browserKey ? state.browserErrors[browserKey] : state.browserGlobalError;
  const designMode = isDesignModeOpen(state.designModes, browserKey);
  const pageCrashed = useBrowserPageCrashed(browser?.browserSessionId);
  const designMarks = useDesignMarks(browserKey);
  const nativeBrowser = hasNativeBrowser();
  const frameRef = useRef<HTMLDivElement>(null);
  const roomRef = useRef<HTMLDivElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const appOrigin = typeof window === 'undefined' ? undefined : window.location.origin;
  const frameSize = useElementSize(frameRef);
  const roomSize = useElementSize(roomRef);
  const frameReady = frameSize.width > 8 && frameSize.height > 8;
  const fitViewport = useMemo(() => viewportFromFrame(frameSize), [frameSize]);
  const initialUrl = safeBrowserUrl(browser?.url, appOrigin);
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const [activeUrl, setActiveUrl] = useState(initialUrl);
  const urlInput = urlDraft ?? browserAddressValue(activeUrl);
  // The size the page has; a pick shows once the sidecar has taken it, so the
  // menu never disagrees with the page.
  const viewportMode: BrowserViewportMode = browser?.viewportMode ?? 'fit';
  const [pencilMode, setPencilMode] = useState(false);
  const [loadFailure, setLoadFailure] = useState<NativeBrowserLoadFailed | null>(null);
  const [loading, setLoading] = useState(false);
  const [canGoBack, setCanGoBack] = useState(browser?.canGoBack ?? false);
  const [canGoForward, setCanGoForward] = useState(browser?.canGoForward ?? false);
  const loadingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const browserIdentityRef = useRef({
    browserKey,
    browserSessionId: browser?.browserSessionId,
  });
  const startLoading = useCallback(() => {
    if (loadingTimerRef.current) clearTimeout(loadingTimerRef.current);
    setLoading(true);
    loadingTimerRef.current = setTimeout(() => {
      loadingTimerRef.current = null;
      setLoading(false);
    }, 10_000);
  }, []);
  const stopLoading = useCallback(() => {
    if (loadingTimerRef.current) {
      clearTimeout(loadingTimerRef.current);
      loadingTimerRef.current = null;
    }
    setLoading(false);
  }, []);

  useEffect(
    () => () => {
      if (loadingTimerRef.current) clearTimeout(loadingTimerRef.current);
    },
    [],
  );

  // Auto-reload: when the agent edits files and the browser shows a local
  // dev server URL, reload the pane after a short debounce so the new code
  // is visible immediately.  The timeout id lives in a ref so that
  // subsequent transcript updates (non-edit events) don't clear a pending
  // reload that was already scheduled.
  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTranscriptEvent = useStoreSelector((current) => {
    const transcript = requestedChatId ? current.transcripts[requestedChatId] : undefined;
    return transcript?.[transcript.length - 1];
  });
  useEffect(() => {
    if (!browserKey) return;
    // Eligibility is checked first so navigating away from a local dev server
    // cancels any reload that was scheduled while the URL was still eligible;
    // otherwise a stale edit reload could fire against an unrelated page.
    if (!isLocalBrowserUrl(activeUrl)) {
      if (reloadTimerRef.current) {
        clearTimeout(reloadTimerRef.current);
        reloadTimerRef.current = null;
      }
      return;
    }
    const last = lastTranscriptEvent;
    if (last?.kind !== 'tool_result') return;
    if (!isEditTool(last.toolName) || last.isError) return;
    if (last.ts <= (reloadedForEdit.get(browserKey) ?? 0)) return;
    if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    const browserSessionId = browser?.browserSessionId;
    reloadTimerRef.current = setTimeout(() => {
      reloadTimerRef.current = null;
      const current = browserIdentityRef.current;
      if (
        browserSessionId &&
        current.browserKey === browserKey &&
        current.browserSessionId === browserSessionId
      ) {
        reloadedForEdit.set(browserKey, last.ts);
        reloadBrowser(browserKey);
      }
    }, 600);
  }, [activeUrl, browser?.browserSessionId, browserKey, lastTranscriptEvent]);

  // Cancel any pending auto-reload when the browser session switches or the
  // component unmounts, so a stale timer doesn't reload the wrong session.
  useEffect(() => {
    return () => {
      if (reloadTimerRef.current) {
        clearTimeout(reloadTimerRef.current);
        reloadTimerRef.current = null;
      }
    };
  }, [browser?.browserSessionId, browserKey]);

  useEffect(() => {
    if (!browser?.url) return;
    const nextUrl = safeBrowserUrl(browser.url, appOrigin);
    if (nextUrl !== activeUrl) {
      if (document.activeElement !== urlInputRef.current) setUrlDraft(null);
      setActiveUrl(nextUrl);
    }
  }, [activeUrl, appOrigin, browser?.url]);

  useEffect(() => {
    if (typeof browser?.canGoBack === 'boolean') setCanGoBack(browser.canGoBack);
    if (typeof browser?.canGoForward === 'boolean') setCanGoForward(browser.canGoForward);
  }, [browser?.canGoBack, browser?.canGoForward]);

  useEffect(() => {
    const browserIdentity = { browserKey, browserSessionId: browser?.browserSessionId };
    const previousIdentity = browserIdentityRef.current;
    if (
      previousIdentity.browserKey === browserIdentity.browserKey &&
      previousIdentity.browserSessionId === browserIdentity.browserSessionId
    )
      return;
    browserIdentityRef.current = browserIdentity;
    // The chat's first page, opened from outside this pane.
    if (
      previousIdentity.browserKey === browserKey &&
      !previousIdentity.browserSessionId &&
      browser?.url &&
      browser.url !== DEFAULT_BROWSER_URL
    )
      startLoading();
    if (shouldResetBrowserLoading(previousIdentity, browserIdentity)) {
      if (loadingTimerRef.current) {
        clearTimeout(loadingTimerRef.current);
        loadingTimerRef.current = null;
      }
      setLoading(false);
    }
    setCanGoBack(browser?.canGoBack ?? false);
    setCanGoForward(browser?.canGoForward ?? false);
    const nextUrl = safeBrowserUrl(browser?.url, appOrigin);
    setActiveUrl(nextUrl);
    setUrlDraft(null);
  }, [
    appOrigin,
    browser?.canGoBack,
    browser?.canGoForward,
    browser?.browserSessionId,
    browser?.url,
    browserKey,
    startLoading,
  ]);

  useEffect(() => {
    setPencilMode(false);
    setLoadFailure(null);
  }, [browser?.browserSessionId, browser?.url, browserKey]);

  useEffect(() => {
    if (!designMode) setPencilMode(false);
  }, [designMode]);

  const requestedViewport = viewportForMode(viewportMode, fitViewport);
  // Laid out from the size the page has, as the Browser host draws it.
  const shownViewport = browser?.viewport ?? requestedViewport;
  const pageFrame = viewportMode === 'fit' ? frameSize : roomSize;
  const browserSessionId = browser?.browserSessionId;
  const subscribeToMarks = useCallback(
    (listener: (event: MarkEvent) => void) =>
      onNativeBrowserDesignEvent((event) => {
        if (event.browserSessionId !== browserSessionId) return;
        if (event.type === 'boxes') listener({ type: 'boxes', boxes: event.boxes });
        else if (event.type === 'select') {
          const { id, box, strokes } = event.selection.anchor;
          listener({ type: 'select', id, box, sketch: strokes !== undefined });
        }
      }),
    [browserSessionId],
  );
  const quickPrompt = useDesignQuickPrompt({
    appSessionId: browserKey,
    surfaceId: browserSessionId,
    subscribe: subscribeToMarks,
    designMode,
    drawing: designMode && pencilMode,
    marks: designMarks,
  });

  // On Fit the page follows the pane: its size goes to the sidecar, which
  // takes it only while the page is still on Fit there, so it never undoes a
  // size an agent has just picked. A pane on its way out, however it was closed,
  // is still mounted while it animates away; it is not followed, so the page
  // keeps the size it had for the agent to work at. It waits for the sidecar
  // to be connected, and so to have taken up the browsers the app kept.
  const leaving = !useIsPresent();
  const followsPane = browser?.viewportMode === 'fit' && !leaving && state.connected;
  const currentViewport = browser?.viewport;
  useEffect(() => {
    if (!browserKey || !currentViewport || !followsPane) return;
    if (sameViewport(currentViewport, fitViewport)) return;
    const id = window.setTimeout(() => {
      resizeBrowserViewport({
        appSessionId: browserKey,
        viewport: fitViewport,
        viewportMode: 'fit',
        follow: true,
      });
    }, 120);
    return () => {
      window.clearTimeout(id);
    };
  }, [browserKey, currentViewport, fitViewport, followsPane]);

  const pickViewport = (mode: BrowserViewportMode) => {
    if (browserKey)
      resizeBrowserViewport({
        appSessionId: browserKey,
        viewport: viewportForMode(mode, fitViewport),
        viewportMode: mode,
      });
  };

  const openCurrentUrl = () => {
    const normalizedUrl = normalizeUrl(urlInput);
    if (browserKey && isSelfBrowserUrl(normalizedUrl, appOrigin)) {
      setUrlDraft(normalizedUrl);
      dispatch({
        type: 'BROWSER_ERROR',
        appSessionId: browserKey,
        message:
          'Cannot open the DROIDEX shell inside its own browser pane. Use a different local app port.',
      });
      return;
    }
    const url = safeBrowserUrl(normalizedUrl, appOrigin);
    setLoadFailure(null);
    startLoading();
    setUrlDraft(null);
    setActiveUrl(url);
    if (browserKey) {
      openBrowser({
        appSessionId: browserKey,
        url,
        viewport: requestedViewport,
        viewportMode,
      });
    }
  };

  const navigateHistory = useCallback(
    async (direction: 'back' | 'forward') => {
      setUrlDraft(null);
      if (!browser?.browserSessionId) return;
      setLoadFailure(null);
      startLoading();
      try {
        const moved =
          direction === 'back'
            ? await goBackNativeBrowser(browser.browserSessionId)
            : await goForwardNativeBrowser(browser.browserSessionId);
        if (!moved) stopLoading();
      } catch (error) {
        stopLoading();
        setLoadFailure({
          browserSessionId: browser.browserSessionId,
          url: activeUrl,
          error: error instanceof Error ? error.message : `Could not go ${direction}.`,
        });
      }
    },
    [activeUrl, browser?.browserSessionId, startLoading, stopLoading],
  );

  const handleLoadFailed = useCallback((failure: NativeBrowserLoadFailed) => {
    setLoadFailure(failure);
  }, []);

  // Esc steps back one level: the prompt box first, then drawing, then design mode.
  const closeQuickPrompt = quickPrompt.prompt ? quickPrompt.close : undefined;
  const stepBackFromDesign = useCallback(() => {
    if (!browserKey) return;
    if (closeQuickPrompt) closeQuickPrompt();
    else if (pencilMode) setPencilMode(false);
    else dispatch({ type: 'SET_DESIGN_MODE', appSessionId: browserKey, open: false });
  }, [browserKey, closeQuickPrompt, dispatch, pencilMode]);

  // D and Esc pressed while the page has the focus. Picks become marks in the
  // Browser host, which follows every chat's page.
  const handleDesignKey = useCallback(
    (key: 'draw' | 'escape') => {
      if (key === 'draw') setPencilMode((drawing) => !drawing);
      else stepBackFromDesign();
    },
    [stepBackFromDesign],
  );

  // The same keys while the app has the focus, unless it is in a text field.
  useEffect(() => {
    if (!designMode) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTextEntry(event.target)) return;
      const escape = event.key === 'Escape';
      const draw =
        event.key.toLowerCase() === 'd' && !event.metaKey && !event.ctrlKey && !event.altKey;
      if (!escape && !draw) return;
      event.preventDefault();
      // Holding a key steps back or toggles drawing once, not on every repeat.
      if (event.repeat) return;
      if (escape) stepBackFromDesign();
      else setPencilMode((drawing) => !drawing);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [designMode, stepBackFromDesign]);

  // Said over the page, so the page keeps its size while the notice is up.
  const failedToLoad = loadFailure
    ? `Could not load ${loadFailure.url}${loadFailure.error ? ` (${loadFailure.error})` : ''}. Check that the server is running.`
    : null;
  const pageProblem = pageCrashed ? 'This page crashed. Retry to load it again.' : failedToLoad;
  const clearPageProblem = () => {
    setLoadFailure(null);
    if (browser) setBrowserPageCrashed(browser.browserSessionId, false);
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <BrowserToolbar
        urlInputRef={urlInputRef}
        urlInput={urlInput}
        pageUrl={activeUrl}
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        loading={loading}
        designMode={designMode}
        designModeDisabled={!browserKey}
        pencilMode={pencilMode}
        expanded={expanded}
        profile={
          browserKey && (
            <ProfileMenu
              browserSessionId={browser?.browserSessionId}
              onReload={() => {
                if (!browser) return;
                startLoading();
                reloadBrowser(browserKey);
              }}
            />
          )
        }
        onUrlInputChange={setUrlDraft}
        onUrlInputReset={() => {
          setUrlDraft(null);
        }}
        onOpen={openCurrentUrl}
        onGoBack={() => void navigateHistory('back')}
        onGoForward={() => void navigateHistory('forward')}
        onReload={() => {
          setUrlDraft(null);
          startLoading();
          if (browserKey && browser) reloadBrowser(browserKey);
          else openCurrentUrl();
        }}
        onToggleDesignMode={() => {
          if (browserKey) dispatch({ type: 'TOGGLE_DESIGN_MODE', appSessionId: browserKey });
        }}
        onTogglePencilMode={() => {
          // The pencil works on its own: it turns design mode on and starts drawing.
          if (!designMode && browserKey) {
            dispatch({ type: 'TOGGLE_DESIGN_MODE', appSessionId: browserKey });
            setPencilMode(true);
          } else setPencilMode((value) => !value);
        }}
        onToggleExpanded={onToggleExpanded}
      />

      <div ref={frameRef} className="relative flex-1 min-h-0 min-w-0">
        <div
          ref={roomRef}
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0"
          style={{ bottom: expanded ? OVER_PAGE_ROOM : 0 }}
        />
        <div className="pointer-events-none absolute inset-x-3 top-3 z-10 mx-auto flex max-w-lg flex-col gap-2">
          {browserError && (
            <Notice
              problem
              onDismiss={() => {
                dispatch({ type: 'BROWSER_ERROR_DISMISSED', appSessionId: browserKey });
              }}
            >
              {browserError}
            </Notice>
          )}
          {browser && <PasskeyNote browserSessionId={browser.browserSessionId} url={activeUrl} />}
          {pageProblem && (
            <Notice
              problem
              action={{
                label: 'Retry',
                onClick: () => {
                  clearPageProblem();
                  startLoading();
                  if (browserKey && browser) reloadBrowser(browserKey);
                  else openCurrentUrl();
                },
              }}
              onDismiss={clearPageProblem}
            >
              {pageProblem}
            </Notice>
          )}
        </div>
        {browserKey && frameReady ? (
          <NativeBrowserSurface
            visibleBrowserSessionId={browser?.browserSessionId}
            url={activeUrl}
            viewport={shownViewport}
            viewportMode={viewportMode}
            designMode={designMode}
            pencilMode={designMode && pencilMode}
            designMarks={designMarks}
            frameSize={pageFrame}
            onLoaded={(event) => {
              setLoadFailure(null);
              stopLoading();
              setCanGoBack(event.canGoBack ?? canGoBack);
              setCanGoForward(event.canGoForward ?? canGoForward);
              const nextUrl = safeBrowserUrl(event.url, appOrigin);
              if (document.activeElement !== urlInputRef.current) setUrlDraft(null);
              setActiveUrl(nextUrl);
              // In the desktop app the Browser host records navigations.
              if (!nativeBrowser && browserKey && event.browserSessionId) {
                dispatch({
                  type: 'BROWSER_NAVIGATED',
                  appSessionId: browserKey,
                  browserSessionId: event.browserSessionId,
                  url: event.url,
                  canGoBack: event.canGoBack,
                  canGoForward: event.canGoForward,
                });
              }
            }}
            onDesignKey={handleDesignKey}
            onLoadFailed={(failure) => {
              stopLoading();
              // Crashes are tracked by the Browser host, pane open or not.
              if (!failure.crashed) handleLoadFailed(failure);
            }}
            expanded={expanded}
          />
        ) : (
          !browserKey && (
            <EmptyState
              className="h-full justify-center px-6"
              icon={Globe}
              title="No chat open"
              description="Open a chat to use its browser."
            />
          )
        )}

        {browserKey && !browser && frameReady && (
          <EmptyState
            // Late, as a page on its way here arrives before it is read.
            className="pointer-events-none absolute inset-0 animate-fade-in-late justify-center px-6 motion-reduce:animate-none"
            icon={Globe}
            title="Open a page"
            description="Type an address above. The agent sees the same page you do."
          >
            <ImportSignInsButton />
          </EmptyState>
        )}

        {/* Design mode's pill takes the size menu's place while it is on. */}
        {expanded ? (
          // A fitted page runs under the row and the composer, so a short, soft
          // veil of the app's background sets them apart from it; a standard
          // size ends above them.
          <div
            className="pointer-events-none absolute inset-x-0 bottom-0 z-10 px-3 pt-8"
            style={{
              paddingBottom: 'calc(var(--composer-height, 0px) + 8px)',
              background:
                viewportMode === 'fit'
                  ? 'linear-gradient(to top, color-mix(in srgb, var(--bg) 70%, transparent), color-mix(in srgb, var(--bg) 40%, transparent) var(--composer-height, 0px), color-mix(in srgb, var(--bg) 15%, transparent) calc(var(--composer-height, 0px) + 44px), transparent)'
                  : undefined,
            }}
          >
            {/* The activity line's opened steps span this row, the composer's
                width, and stay within the room above it. */}
            <div
              className="relative mx-auto flex max-w-4xl items-center gap-2 [&>*]:pointer-events-auto"
              style={{ '--page-room': `${String(roomSize.height)}px` } as CSSProperties}
            >
              {activity}
              {browser && !designMode && (
                <ViewportMenu
                  className="relative ml-auto shrink-0"
                  mode={viewportMode}
                  fitViewport={fitViewport}
                  onSelect={pickViewport}
                />
              )}
            </div>
          </div>
        ) : (
          browser &&
          !designMode && (
            <ViewportMenu
              className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2"
              mode={viewportMode}
              fitViewport={fitViewport}
              onSelect={pickViewport}
            />
          )
        )}
        <DesignQuickPrompt
          quick={quickPrompt}
          page={pageLayout(pageFrame, shownViewport, viewportMode)}
          // In full screen the composer floats over the page's foot.
          floor={expanded ? roomSize.height : frameSize.height}
        />
        <DesignModePill
          open={Boolean(browser) && designMode}
          drawing={pencilMode}
          // In full screen the composer sits over the page's foot, so the pill
          // rises above it and the activity row.
          bottom={expanded ? 'calc(var(--composer-height, 0px) + 52px)' : undefined}
          onDone={() => {
            if (browserKey)
              dispatch({ type: 'SET_DESIGN_MODE', appSessionId: browserKey, open: false });
          }}
        />
      </div>
    </div>
  );
}

function isTextEntry(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}
