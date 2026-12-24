import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { AppBlockDrawing } from './AppBlockDrawing';
import { AppBlockErrorFallback } from './AppBlockErrorFallback';
import { AppLoadingSurface } from './AppLoadingSurface';
import {
  APP_BUILD_TIMEOUT_MS,
  DEFAULT_APP_HEIGHT,
  createAppHeightScheduler,
  appBlockStartupTransition,
  appBlockReadyFromMessage,
  appBlockEscapeFromMessage,
  appBlockHeightFromMessage,
  appBlockMathRequestFromMessage,
  appBlockPrompt,
  appBlockPromptPort,
  createAppBridgeSession,
  currentAppBlockTheme,
  renderAppBlockMath,
  type AppBlockStartupState,
} from './appBlockRuntime';
import { createAppDocument } from './appBlockDocument';
import { ChatDraftContext } from '../features/composer-drafts/chatDraft';
import { setRecent } from '../lib/recentValues';
import { ExpandableAppSurface, type AppExpansion } from './AppBlockExpandableSurface';

// The transcript unmounts rows out of sight, so an App that ran before takes its
// last height at once and boots inside it.
const appHeights = new Map<string, number>();

// The source up to what the model is in the middle of: a tag, a script or a table
// row. Half a tag would show as text, and half a row has the wrong number. The
// empty row left in an open table says that more is coming.
function drawableMarkup(source: string): string {
  const whole = source.replace(/<(?:[/a-z!][^<>]*)?$/i, '');
  const script = whole.lastIndexOf('<script');
  if (script > whole.lastIndexOf('</script')) return whole.slice(0, script);
  const table = whole.lastIndexOf('<table');
  const row = whole.lastIndexOf('<tr');
  const isRowOpen = row > table && table > whole.lastIndexOf('</table');
  return isRowOpen ? `${whole.slice(0, row)}<tr>` : whole;
}

// Another pick from the same App takes the place of an untouched earlier one.
function draftWithPick(draft: string, words: string, replaced: string | null): string {
  const isRepeat = replaced !== null && (draft === replaced || draft.endsWith(`\n\n${replaced}`));
  const kept = (isRepeat ? draft.slice(0, -replaced.length) : draft).trimEnd();
  return kept ? `${kept}\n\n${words}` : words;
}

/**
 * An App in the chat. One that is being written is drawn as it arrives, and its
 * drawing stays up until the finished App is ready to take its place.
 */
export function AppFrame({
  source,
  isBuilding,
  instanceId,
}: {
  source: string;
  isBuilding: boolean;
  instanceId: string;
}) {
  const [isDrawn, setIsDrawn] = useState(isBuilding);
  const takeOver = useCallback(() => {
    setIsDrawn(false);
  }, []);
  return (
    <>
      {isDrawn && <AppBlockDrawing markup={drawableMarkup(source)} instanceId={instanceId} />}
      {!isBuilding && (
        <RunningAppFrame
          key={source}
          source={source}
          instanceId={instanceId}
          onSettled={isDrawn ? takeOver : undefined}
        />
      )}
    </>
  );
}

export function RunningAppFrame({
  source,
  instanceId,
  onSettled,
}: {
  source: string;
  instanceId: string;
  /** Given while a drawing stands in; called once the App or its error can replace it. */
  onSettled?: () => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState<number | null>(() =>
    // A drawing stays up until this very frame has something to show.
    onSettled ? null : (appHeights.get(source) ?? null),
  );
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [theme] = useState(currentAppBlockTheme);
  const [bridge] = useState(createAppBridgeSession);
  const frameDocument = useMemo(
    () => createAppDocument(source, instanceId, theme, bridge.token),
    [bridge.token, instanceId, source, theme],
  );
  // The frame of an App that never ran stays hidden while it boots, so the reveal
  // lands at its real measured height instead of jumping from the default one.
  const [expired, setExpired] = useState(false);
  const [expansion, setExpansion] = useState<AppExpansion | null>(null);
  const collapse = useCallback(() => {
    setExpansion(null);
  }, []);
  useEffect(() => {
    // Full screen gives an App another width, and with it another height.
    if (height !== null && !expansion) setRecent(appHeights, source, height);
  }, [expansion, height, source]);
  const editDraft = useContext(ChatDraftContext);
  const lastPick = useRef<string | null>(null);
  const pick = useCallback(
    (words: string) => {
      const frame = iframeRef.current;
      if (!editDraft) return;
      const replaced = lastPick.current;
      lastPick.current = words;
      // Leaving full screen gives its own button the focus, so it goes first.
      flushSync(() => {
        setExpansion(null);
      });
      flushSync(() => {
        editDraft(frame, ({ text }) => ({ text: draftWithPick(text, words, replaced) }));
      });
      // The composer has the focus now, and typing goes on after the new words.
      const composer = document.activeElement;
      if (!composer || composer === frame) return;
      const selection = getSelection();
      selection?.selectAllChildren(composer);
      selection?.collapseToEnd();
    },
    [editDraft],
  );
  const [promptPort, setPromptPort] = useState<MessagePort | null>(null);
  useEffect(() => {
    if (!promptPort) return;
    promptPort.onmessage = (event: MessageEvent) => {
      const words = appBlockPrompt(event.data);
      if (words) pick(words);
    };
  }, [pick, promptPort]);
  // A failed App shows its error instead of a frame, so it never reveals.
  const hasFailed = runtimeError !== null;
  const isVisible = height !== null || expired;
  const isSettled = isVisible || hasFailed;
  useLayoutEffect(() => {
    if (isSettled) onSettled?.();
  }, [isSettled, onSettled]);
  const syncTheme = useCallback(() => {
    const frame = iframeRef.current;
    if (!frame) return;
    const nextTheme = currentAppBlockTheme();
    // Chromium paints an opaque canvas when the frame and document schemes differ.
    frame.style.colorScheme = nextTheme.colorScheme;
    frame.contentWindow?.postMessage(
      {
        type: 'droidex:theme-update',
        instanceId,
        bridgeToken: bridge.token,
        theme: nextTheme,
      },
      '*',
    );
  }, [bridge.token, instanceId]);

  useEffect(() => {
    if (hasFailed || isVisible) return;
    const ceiling = setTimeout(() => {
      setExpired(true);
    }, APP_BUILD_TIMEOUT_MS);
    return () => {
      clearTimeout(ceiling);
    };
  }, [hasFailed, isVisible]);

  useEffect(() => {
    if (hasFailed) return;
    // Update CSS in place: changing srcDoc would discard the user's controls.
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'class'],
    });
    return () => {
      observer.disconnect();
    };
  }, [hasFailed, syncTheme]);

  useLayoutEffect(() => {
    let disposed = false;
    let startupState: AppBlockStartupState = 'waiting';
    const heights = createAppHeightScheduler(setHeight);
    const onMessage = (event: MessageEvent) => {
      const frameWindow = iframeRef.current?.contentWindow;
      if (!frameWindow || event.source !== frameWindow) return;
      const port = appBlockPromptPort(event, instanceId, bridge.token);
      if (port) {
        // The first one is the frame's own. A later one would come from the App.
        setPromptPort((current) => current ?? port);
        return;
      }
      const startup = appBlockStartupTransition(startupState, event.data, instanceId, bridge.token);
      startupState = startup.state;
      if (startup.error) {
        bridge.guard.fail();
        setRuntimeError(startup.error);
        return;
      }
      if (appBlockReadyFromMessage(event.data, instanceId, bridge.token)) {
        return;
      }
      if (startupState !== 'ready') return;
      if (appBlockEscapeFromMessage(event.data, instanceId, bridge.token)) {
        setExpansion(null);
        return;
      }
      const nextHeight = appBlockHeightFromMessage(event.data, instanceId, bridge.token);
      if (nextHeight !== undefined) {
        if (!bridge.guard.acceptHeight(nextHeight)) return;
        heights.schedule(nextHeight);
        return;
      }
      const mathRequest = appBlockMathRequestFromMessage(event.data, instanceId, bridge.token);
      if (!mathRequest) return;
      if (!bridge.guard.startMath()) {
        frameWindow.postMessage(
          {
            type: 'droidex:math-rendered',
            instanceId,
            bridgeToken: bridge.token,
            requestId: mathRequest.requestId,
          },
          '*',
        );
        return;
      }
      void renderAppBlockMath(mathRequest)
        .then((html) => {
          if (disposed || iframeRef.current?.contentWindow !== frameWindow) return;
          frameWindow.postMessage(
            {
              type: 'droidex:math-rendered',
              instanceId,
              bridgeToken: bridge.token,
              requestId: mathRequest.requestId,
              html,
            },
            '*',
          );
        })
        .catch(() => {
          if (disposed || iframeRef.current?.contentWindow !== frameWindow) return;
          frameWindow.postMessage(
            {
              type: 'droidex:math-rendered',
              instanceId,
              bridgeToken: bridge.token,
              requestId: mathRequest.requestId,
            },
            '*',
          );
        });
    };
    window.addEventListener('message', onMessage);
    return () => {
      disposed = true;
      heights.cancel();
      window.removeEventListener('message', onMessage);
    };
  }, [bridge, instanceId]);

  if (hasFailed) {
    return <AppBlockErrorFallback message={runtimeError} source={source} />;
  }

  return (
    <ExpandableAppSurface
      expansion={expansion}
      canExpand={isVisible}
      onExpand={setExpansion}
      onCollapse={collapse}
    >
      {!isVisible && <AppLoadingSurface title="Starting interactive app" />}
      <iframe
        ref={iframeRef}
        onLoad={() => {
          const frameWindow = iframeRef.current?.contentWindow;
          frameWindow?.postMessage(
            {
              type: 'droidex:host-ready',
              instanceId,
              bridgeToken: bridge.token,
            },
            '*',
          );
          syncTheme();
        }}
        title="Interactive App block"
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        // The hidden frame must still load: a lazy one below the fold would
        // never boot, and the build surface would never end.
        loading="eager"
        srcDoc={frameDocument}
        aria-hidden={isVisible ? undefined : true}
        tabIndex={isVisible ? undefined : -1}
        className={`min-w-0 w-full border-0 bg-transparent ${
          isVisible ? 'block' : 'invisible pointer-events-none absolute inset-x-0 top-0'
        }`}
        style={{ height: height ?? DEFAULT_APP_HEIGHT, colorScheme: theme.colorScheme }}
      />
    </ExpandableAppSurface>
  );
}
