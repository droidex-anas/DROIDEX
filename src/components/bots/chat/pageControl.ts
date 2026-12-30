import type { BrowserState } from '@droidex/protocol';
import { useStoreSelector } from '../../../hooks/useStore';
import { setBrowserControl } from '../../../lib/commands';
import { openPageWindow, setBotUi } from './botUi';

/** A chat's page, for as long as it is open. */
export function useChatPage(chat: string | undefined): BrowserState | undefined {
  return useStoreSelector((state) =>
    chat !== undefined && chat in state.browsers && state.browsers[chat].url !== ''
      ? state.browsers[chat]
      : undefined,
  );
}

/** Whether you took a chat's browser to yourself. Its agent can't use or see it until you hand it back. */
export function useHoldsPage(chat: string | undefined): boolean {
  return useChatPage(chat)?.userControl === true;
}

/** Takes a chat's page to yourself, in a window of its own. Closing that keeps it yours. */
export function takePage(chat: string): void {
  setBrowserControl(chat, true);
  openPageWindow(chat);
}

export function closePageWindow(): void {
  setBotUi({ pageWindow: null });
}

/** Its window closes by itself once the page is back with the agent. */
export function handBackPage(chat: string): void {
  setBrowserControl(chat, false);
}
