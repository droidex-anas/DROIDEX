import type { RemoteState } from '../../../packages/remote/src/desktop';

/**
 * The host a Remote address opens under, such as `droidex.vercel.app`. An
 * empty client URL is the never-configured state, which is the official one.
 */
export function remoteClientHost(state: RemoteState): string {
  const url = state.clientUrl || 'https://droidex.vercel.app';
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
