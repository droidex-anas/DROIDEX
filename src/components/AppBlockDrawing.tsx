import { useEffect, useMemo, useRef, useState } from 'react';
import { createDrawingDocument } from './appBlockDocument';
import {
  appBlockHeightFromMessage,
  createAppBridgeSession,
  currentAppBlockTheme,
} from './appBlockRuntime';

const DRAW_INTERVAL_MS = 80;

/**
 * An App while the model still writes it: its markup appears as it is written,
 * in a frame of its own that runs none of the App's scripts and takes no input.
 */
export function AppBlockDrawing({ markup, instanceId }: { markup: string; instanceId: string }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const latestMarkup = useRef(markup);
  const [loaded, setLoaded] = useState(false);
  const [height, setHeight] = useState(0);
  const [theme] = useState(currentAppBlockTheme);
  const [{ token }] = useState(createAppBridgeSession);
  const frameDocument = useMemo(
    () => createDrawingDocument(instanceId, theme, token),
    [instanceId, theme, token],
  );

  useEffect(() => {
    latestMarkup.current = markup;
  }, [markup]);

  useEffect(() => {
    if (!loaded) return;
    let drawn = '';
    // A steady beat, so text that streams in on every frame is parsed only a
    // few times a second.
    const beat = setInterval(() => {
      const next = latestMarkup.current;
      if (next === drawn) return;
      drawn = next;
      frameRef.current?.contentWindow?.postMessage(
        { type: 'droidex:draw', instanceId, bridgeToken: token, markup: next },
        '*',
      );
    }, DRAW_INTERVAL_MS);
    return () => {
      clearInterval(beat);
    };
  }, [instanceId, loaded, token]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frameWindow = frameRef.current?.contentWindow;
      if (!frameWindow || event.source !== frameWindow) return;
      const reported = appBlockHeightFromMessage(event.data, instanceId, token);
      if (reported === undefined) return;
      // Half-written styles can make a drawing shorter for a moment. It only
      // grows, so the chat around it never bounces.
      setHeight((current) => Math.max(current, reported));
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, [instanceId, token]);

  return (
    <iframe
      ref={frameRef}
      onLoad={() => {
        setLoaded(true);
      }}
      title="App being drawn"
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={frameDocument}
      aria-hidden
      inert
      className="pointer-events-none block w-full min-w-0 border-0 bg-transparent"
      style={{ height, colorScheme: theme.colorScheme }}
    />
  );
}
