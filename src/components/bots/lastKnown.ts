import { parseBotLook } from '@droidex/protocol';
import { getLocalStorage } from '../../lib/localStorage';
import { publishBotStatus, readBotStatus } from './botStatus';

const KEY = 'droidex-bot-known';

/** Who it was the last time, for its row to be itself before it has loaded, which takes a check of every harness. */
export function recallBot(): void {
  const status = readBotStatus();
  if (status.loaded) return;
  try {
    const saved: unknown = JSON.parse(getLocalStorage()?.getItem(KEY) ?? 'null');
    const { name, look } = (saved ?? {}) as { name?: unknown; look?: unknown };
    const known = parseBotLook(look, '');
    if (known && typeof name === 'string')
      publishBotStatus({ ...status, met: true, name, look: known });
  } catch {
    // Not what this version writes: it is itself once it has loaded.
  }
}

export function rememberBot(): void {
  const { met, name, look } = readBotStatus();
  if (!met) return;
  try {
    getLocalStorage()?.setItem(KEY, JSON.stringify({ name, look }));
  } catch {
    // Storage is full or denied: next launch it is itself once it has loaded.
  }
}
