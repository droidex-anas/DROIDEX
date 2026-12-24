import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Globe, RefreshCw } from '@droidex/icons';
import type { BotSnapshot } from '@droidex/protocol';
import { useStoreSelector } from '../../../hooks/useStore';
import { reloadBrowser, setBrowserControl } from '../../../lib/commands';
import { onNativeBrowserLoadFailed, onNativeBrowserLoaded } from '../../../lib/nativeBrowser';
import { openExternal } from '../../../lib/onboarding';
import { safeBrowserUrl } from '../../browser/browserUrlSafety';
import { NativeBrowserSurface } from '../../browser/NativeBrowserSurface';
import { useElementSize } from '../../browser/useElementSize';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { PanelHeader } from '../../ui/PanelHeader';
import { Tooltip } from '../../ui/Tooltip';
import { nameOf } from '../botView';
import { useHoldsPage } from './pageControl';

const nothing = () => undefined;

/** Whether the page last failed to load, until it loads or is asked for again. */
function useLoadFailed(browserSessionId: string | undefined) {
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
  return { failed, setFailed };
}

/** The page the bot, or one of its agents, has open. It is live: you can use it too. */
export function BrowserPage({ chat, snapshot }: { chat: string; snapshot: BotSnapshot }) {
  const browser = useStoreSelector((state) =>
    chat in state.browsers ? state.browsers[chat] : undefined,
  );
  const frame = useRef<HTMLDivElement>(null);
  const size = useElementSize(frame);
  const { failed, setFailed } = useLoadFailed(browser?.browserSessionId);
  const holds = useHoldsPage(chat);
  const url = browser?.url;
  if (!url) {
    return (
      <EmptyState
        icon={Globe}
        title="No page open"
        description="It shows here when it opens one."
      />
    );
  }
  const reload = () => {
    setFailed(false);
    reloadBrowser(chat);
  };
  return (
    <>
      <PanelHeader
        field={
          <span className="min-w-0 flex-1 truncate text-body text-secondary">
            {url.replace(/^https?:\/\//, '')}
          </span>
        }
      >
        {!holds && (
          <Button
            size="sm"
            className="mr-1"
            onClick={() => {
              setBrowserControl(chat, true);
            }}
          >
            Take control
          </Button>
        )}
        <Tooltip label="Reload">
          <Button variant="ghost" size="sm" icon={RefreshCw} aria-label="Reload" onClick={reload} />
        </Tooltip>
        <Tooltip label="Open in your browser">
          <Button
            variant="ghost"
            size="sm"
            icon={ExternalLink}
            aria-label="Open in your browser"
            onClick={() => {
              void openExternal(url);
            }}
          />
        </Tooltip>
      </PanelHeader>
      {holds && (
        <div
          role="status"
          className="mx-2 mb-2 flex shrink-0 items-center gap-3 rounded-lg bg-elevated py-2 pl-3.5 pr-2"
        >
          <p className="min-w-0 flex-1 text-pretty text-body text-secondary">
            <span className="text-body-strong text-primary">You have this page.</span>{' '}
            {chat === snapshot.home.activeAppSessionId ? nameOf(snapshot) : 'The agent'} can’t see
            or use it until you give it back.
          </p>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setBrowserControl(chat, false);
            }}
          >
            Give back
          </Button>
        </div>
      )}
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
            url={safeBrowserUrl(url, window.location.origin)}
            viewport={browser.viewport}
            viewportMode={browser.viewportMode}
            designMode={false}
            pencilMode={false}
            designMarks={[]}
            frameSize={size}
            onLoaded={nothing}
            onDesignKey={nothing}
          />
        )}
      </div>
    </>
  );
}
