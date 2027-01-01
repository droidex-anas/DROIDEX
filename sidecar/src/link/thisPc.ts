import { availableParallelism, freemem, hostname, loadavg, totalmem } from 'node:os';
import { pcNameSchema } from '@droidex/protocol/wire';
import { nonEmptyEnv } from '../droidexPaths.js';
import type { PcLoad } from '../runs/runLink.js';

/** The name this PC has on the others. */
export function thisPcName(): string {
  const name = hostname().replace(/\..*$/, '').slice(0, 40);
  return pcNameSchema.safeParse(name).success ? name : 'My PC';
}

/** The relay that Remote uses too (electron/remoteAccess.cjs). */
export function linkRelayUrl(): string {
  return nonEmptyEnv(
    process.env.DROIDEX_REMOTE_RELAY_URL,
    'wss://droidex-relay.mdanas7869292.workers.dev',
  );
}

const inMb = (bytes: number) => Math.round(bytes / 1024 ** 2);

export const thisPcLoad = (): PcLoad => ({
  freeMemoryMb: inMb(freemem()),
  totalMemoryMb: inMb(totalmem()),
  cpuCount: availableParallelism(),
  // Node always says 0 on Windows.
  loadAverage: process.platform === 'win32' ? undefined : Math.round((loadavg()[0] ?? 0) * 10) / 10,
});
