import { useEffect, useRef, useState } from 'react';
import { Globe } from '@droidex/icons';
import type { BrowserState } from '@droidex/protocol';
import { reloadBrowser } from '../../../lib/commands';
import { onNativeBrowserLoadFailed, onNativeBrowserLoaded } from '../../../lib/nativeBrowser';
import { safeBrowserUrl } from '../../browser/browserUrlSafety';
import { NativeBrowserSurface } from '../../browser/NativeBrowserSurface';
import { useElementSize } from '../../browser/useElementSize';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';

const nothing = () => undefined;

/** Whether the page last failed to load, until it loads or is asked for again. */
export function usePageLoad(chat: string, browserSessionId: string | undefined) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!browserSessionId) return;
    const stops = [
      onNativeBrowserLoadFailed((failure) => {
        if (failure.browserSessionId === browserSessionId) setFailed(true);
      }),
      onNativeBrowserLoaded((page) => {
        if (page.browserSessionId === browserSessionId) setFailed(false);
      }),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, [browserSessionId]);
  const reload = () => {
    setFailed(false);
    reloadBrowser(chat);
  };
  return { failed, reload };
}

/** A chat's page itself, which takes your clicks and keys. */
export function PageView({
  browser,
  load: { failed, reload },
  inDialog = false,
}: {
  browser: BrowserState;
  load: ReturnType<typeof usePageLoad>;
  inDialog?: boolean;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const size = useElementSize(frame);
  return (
    <div ref={frame} className="relative min-h-0 min-w-0 flex-1">
      {failed ? (
        <EmptyState
          icon={Globe}
          title="This page didn’t load"
          description="What it runs on may have stopped. Try again, or ask for it in the chat."
        >
          <Button onClick={reload}>Try again</Button>
        </EmptyState>
      ) : (
        <NativeBrowserSurface
          visibleBrowserSessionId={browser.browserSessionId}
          url={safeBrowserUrl(browser.url, window.location.origin)}
          viewport={browser.viewport}
          viewportMode={browser.viewportMode}
          designMode={false}
          pencilMode={false}
          designMarks={[]}
          inDialog={inDialog}
          frameSize={size}
          onLoaded={nothing}
          onDesignKey={nothing}
        />
      )}
    </div>
  );
}
