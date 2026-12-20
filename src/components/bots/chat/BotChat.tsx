import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from 'react';
import { AnimatePresence } from 'framer-motion';
import { BotComposer } from './BotComposer';
import { BotThread } from './BotThread';
import { BotHeader } from './BotHeader';
import { BotPanel } from './BotPanel';
import { CharacterDialog } from './CharacterDialog';
import { InstructionsDialog } from './InstructionsDialog';
import { BotWake } from './BotWake';
import { markRead, setPanel, useBotChat } from './chatStore';

/** The bot's chat, filling the main pane: you text it like a person. */
export default function BotChat() {
  const chat = useBotChat();
  const asleep = chat.facts.stage === 'asleep';

  useEffect(() => {
    markRead();
  }, [chat.items.length]);

  const root = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(root);
  const panelOpen = !asleep && chat.panel.open;

  // Over the chat in a narrow window, the panel closes when you go back to the chat.
  const onChatPress = (event: PointerEvent) => {
    if (!narrow || !panelOpen) return;
    if (event.target instanceof Element && event.target.closest('[data-panel-toggle]')) return;
    setPanel({ open: false });
  };

  return (
    <div ref={root} className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <div onPointerDown={onChatPress} className="relative flex min-w-0 flex-1 flex-col">
        {/* The chat runs up under the bot's face and fades out before the window's edge. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-10 h-36 bg-gradient-to-b from-bg from-50% to-transparent"
        />
        <div data-electron-drag-region className="absolute inset-x-0 top-0 z-10 h-9" />
        <BotHeader chat={chat} />
        {asleep ? (
          <BotWake chat={chat} />
        ) : (
          <>
            <BotThread chat={chat} />
            <BotComposer chat={chat} />
          </>
        )}
      </div>
      <AnimatePresence>
        {panelOpen && <BotPanel key="panel" chat={chat} overlay={narrow} />}
      </AnimatePresence>
      {chat.dialog === 'character' && <CharacterDialog chat={chat} />}
      {chat.dialog === 'instructions' && <InstructionsDialog chat={chat} />}
    </div>
  );
}

/** Below this, the chat would get too thin beside the panel, so the panel goes over it. */
const DOCK_MIN_PX = 880;

function useNarrow(ref: RefObject<HTMLElement | null>): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      setNarrow(entry.contentRect.width < DOCK_MIN_PX);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [ref]);
  return narrow;
}
