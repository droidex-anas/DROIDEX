import { useEffect, useRef, useState } from 'react';
import type { BotSnapshot } from '@droidex/protocol';
import { openBrowser } from '../../../lib/commands';
import { goBackNativeBrowser } from '../../../lib/nativeBrowser';
import { AddressBar } from '../../browser/BrowserToolbar';
import { browserAddressValue, safeBrowserUrl } from '../../browser/browserUrlSafety';
import { nameOf } from '../botView';
import { BrowserWindow } from '../kit/BrowserWindow';
import { closePageWindow, handBackPage, useChatPage } from './pageControl';
import { PageView, usePageLoad } from './PageView';

/** The page you took, to use by yourself. */
export function PageWindow({ chat, snapshot }: { chat: string; snapshot: BotSnapshot }) {
  const browser = useChatPage(chat);
  const load = usePageLoad(chat, browser?.browserSessionId);
  const field = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const isClosed = browser === undefined;
  const isYours = browser?.userControl === true;
  const wasYours = useRef(false);
  // Closed any sooner, the chat would say for a moment that you still have it.
  useEffect(() => {
    if (isYours) wasYours.current = true;
    else if (isClosed || wasYours.current) closePageWindow();
  }, [isYours, isClosed]);
  if (!browser) return null;
  const { browserSessionId, url, viewport, viewportMode, canGoBack = false } = browser;
  const open = () => {
    const address = safeBrowserUrl(typed ?? url, window.location.origin);
    openBrowser({ appSessionId: chat, url: address, viewport, viewportMode });
    setTyped(null);
    field.current?.blur();
  };
  return (
    <BrowserWindow
      name={chat === snapshot.home.activeAppSessionId ? nameOf(snapshot) : 'The agent'}
      canGoBack={canGoBack}
      onBack={() => {
        goBackNativeBrowser(browserSessionId).catch(() => undefined);
      }}
      address={
        <AddressBar
          inputRef={field}
          value={typed ?? browserAddressValue(url)}
          pageUrl={url}
          onChange={setTyped}
          onReset={() => {
            setTyped(null);
          }}
          onOpen={open}
        />
      }
      page={<PageView browser={browser} load={load} inDialog />}
      onClose={closePageWindow}
      onHandBack={() => {
        handBackPage(chat);
      }}
    />
  );
}
