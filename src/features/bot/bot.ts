import { useSyncExternalStore } from 'react';
import { bridge } from '../../lib/bridge';
import { BotClient, type BotClientState } from './client';

/** The window's one Bot client. Only lazy screens import it, so its wire schemas stay out of the first load. */
export const bot = new BotClient(bridge);

const subscribe = (listener: () => void) => bot.subscribe(listener);

/** A part of Bot's state. `select` returns something the state holds, or a primitive. */
export function useBot<T>(select: (state: BotClientState) => T): T {
  return useSyncExternalStore(subscribe, () => select(bot.getState()));
}
