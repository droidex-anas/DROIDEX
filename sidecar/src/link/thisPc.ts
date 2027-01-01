import { hostname } from 'node:os';
import { pcNameSchema } from '@droidex/protocol/wire';
import { nonEmptyEnv } from '../droidexPaths.js';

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
