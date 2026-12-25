import { useSyncExternalStore } from 'react';

/** Names the bot's chat among the app's own, on a card or a notification about it. */
export const BOT_CHAT = 'droidex-bot';

/** What of the welcome covers the whole window. Without it, you meet in the bot's pane. */
type WelcomeCover = 'film' | 'steps' | null;

// Whether the bot's chat fills the main pane, and its welcome the window. Kept
// apart from both so the shell can read it without loading them.
let chatOpen = false;
let welcome: WelcomeCover = null;
const listeners = new Set<() => void>();

function announce() {
  listeners.forEach((listener) => {
    listener();
  });
}

function setOpen(open: boolean) {
  if (chatOpen === open) return;
  chatOpen = open;
  announce();
}

export function coverWithWelcome(cover: WelcomeCover): void {
  welcome = cover;
  announce();
}

export function readWelcomeCover(): WelcomeCover {
  return welcome;
}

export function useWelcomeCover(): WelcomeCover {
  return useSyncExternalStore(onBotChatOpen, readWelcomeCover);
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
