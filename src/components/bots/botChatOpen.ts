import { useSyncExternalStore } from 'react';

/** Names the bot's chat among the app's own, on a card or a notification about it. */
export const BOT_CHAT = 'droidex-bot';

// Whether the bot's chat fills the main pane. Kept apart from the chat itself
// so the shell can read it without loading the chat.
let chatOpen = false;
const listeners = new Set<() => void>();

function setOpen(open: boolean) {
  if (chatOpen === open) return;
  chatOpen = open;
  listeners.forEach((listener) => {
    listener();
  });
}

export function openBotChat(): void {
  setOpen(true);
}

export function closeBotChat(): void {
  setOpen(false);
}

export function isBotChatOpen(): boolean {
  return chatOpen;
}

export function onBotChatOpen(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useBotChatOpen(): boolean {
  return useSyncExternalStore(onBotChatOpen, isBotChatOpen);
}
