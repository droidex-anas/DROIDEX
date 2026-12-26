import { parseBotLook } from '@droidex/protocol';
import type { AccountUsage } from './accounts';
import { PROVIDER_LABELS } from '../../features/providers/providerIdentity';
import { getLocalStorage } from '../../lib/localStorage';
import { publishBotStatus, readBotStatus } from './botStatus';

const KEY = 'droidex-bot-known';
const USAGE_KEY = 'droidex-usage-known';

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

function isUsage(value: unknown): value is AccountUsage[] {
  return (
    Array.isArray(value) &&
    value.every(
      (one: Partial<AccountUsage> | null) =>
        typeof one?.id === 'string' &&
        typeof one.provider === 'string' &&
        one.provider in PROVIDER_LABELS &&
        typeof one.label === 'string' &&
        Array.isArray(one.pools) &&
        one.pools.length > 0,
    )
  );
}

/** What was last read of your plans, for the sidebar to show until they are read again. */
export function recallUsage(): void {
  const status = readBotStatus();
  if (status.loaded || status.usage.length > 0) return;
  try {
    const usage: unknown = JSON.parse(getLocalStorage()?.getItem(USAGE_KEY) ?? 'null');
    if (isUsage(usage)) publishBotStatus({ ...status, usage });
  } catch {
    // Not what this version writes: it shows once it has been read.
  }
}

export function rememberUsage(): void {
  const { loaded, usage } = readBotStatus();
  if (!loaded) return;
  try {
    getLocalStorage()?.setItem(USAGE_KEY, JSON.stringify(usage));
  } catch {
    // Storage is full or denied: next launch it shows once it has been read.
  }
}
