import { lazy, Suspense, useEffect, useRef, type PointerEvent } from 'react';
import { AnimatePresence, LayoutGroup } from 'framer-motion';
import { useWidth } from '../../../hooks/useWidth';
import { BotComposer } from './BotComposer';
import { BotFace, BotTopRow } from './BotHeader';
import { BotPanel } from './BotPanel';
import { BotSetup } from './BotSetup';
import { BotThread } from './BotThread';
import { CharacterDialog } from './CharacterDialog';
import { InstructionsDialog } from './InstructionsDialog';
import { markRead, setPanel, useBotChat, type PanelView } from './chatStore';

const BotGallery = lazy(() => import('../kit/BotGallery'));

/** The bot's chat, filling the main pane: you text it like a person. */
export default function BotChat() {
  const chat = useBotChat();

  useEffect(() => {
    markRead();
  }, [chat.items.length]);

  const root = useRef<HTMLDivElement>(null);
  const width = useWidth(root);
  const panelWidth = panelWidthFor(chat.panel.view, width);
  const narrow = width - panelWidth < CHAT_MIN_PX;
  const panelOpen = chat.met && chat.panel.open;

  // Over the chat in a narrow window, the panel closes when you go back to the chat.
  const onChatPress = (event: PointerEvent) => {
    if (!narrow || !panelOpen) return;
    if (event.target instanceof Element && event.target.closest('[data-panel-toggle]')) return;
    setPanel({ open: false });
  };

  if (chat.gallery) {
    return (
      <Suspense fallback={null}>
        <BotGallery />
      </Suspense>
    );
  }

  return (
    <LayoutGroup id="bot-chat">
      <div ref={root} className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
        <div onPointerDown={onChatPress} className="bot-pane relative flex min-w-0 flex-1 flex-col">
          <BotTopRow chat={chat} />
          {chat.met ? (
            <>
              {/* The chat runs up under the bot's face and fades out before the window's edge. */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 z-10 h-32 bg-gradient-to-b from-bg from-50% to-transparent"
              />
              <BotFace chat={chat} />
              <BotThread chat={chat} />
              <BotComposer chat={chat} />
            </>
          ) : (
            <BotSetup chat={chat} />
          )}
        </div>
        <AnimatePresence>
          {panelOpen && <BotPanel key="panel" chat={chat} width={panelWidth} overlay={narrow} />}
        </AnimatePresence>
        {chat.dialog === 'character' && <CharacterDialog chat={chat} />}
        {chat.dialog === 'instructions' && <InstructionsDialog chat={chat} />}
      </div>
    </LayoutGroup>
  );
}

/** Below this the chat gets too thin beside the panel, so the panel goes over it. */
const CHAT_MIN_PX = 440;

/** As wide as DROIDEX's context panel; the browser takes about half, for the page. */
function panelWidthFor(view: PanelView, width: number): number {
  if (view === 'about') return 312;
  return Math.round(Math.min(720, Math.max(400, width * 0.52)));
}
