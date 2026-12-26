import {
  HANDLE_PATTERN,
  MAX_PROFILE_PAYLOAD_LENGTH,
  readBoundedJson,
  verifyPublishedProfile,
  type PublicProfileSnapshot,
} from '../../packages/remote/src';

const MAX_PROFILE_RESPONSE_BYTES = MAX_PROFILE_PAYLOAD_LENGTH + 4096;

const DEFAULT_RELAY_URL = 'https://droidex-relay.mdanas7869292.workers.dev';

export type ProfileLoadResult =
  | { status: 'verified'; profile: PublicProfileSnapshot }
  | { status: 'not-published' }
  | { status: 'unavailable' }
  | { status: 'unverified' };

export async function loadPublishedProfile(
  username: string,
  signal: AbortSignal,
): Promise<ProfileLoadResult> {
  if (!HANDLE_PATTERN.test(username)) return { status: 'unverified' };
  try {
    const response = await fetch(profileUrl(username), {
      method: 'GET',
      cache: 'no-store',
      signal,
    });
    if (response.status === 404) return { status: 'not-published' };
    if (!response.ok) return { status: 'unavailable' };
    const result = await readBoundedJson(response, MAX_PROFILE_RESPONSE_BYTES);
    if (!result.ok) return { status: 'unverified' };
    const published = await verifyPublishedProfile(result.value, username);
    return published
      ? { status: 'verified', profile: published.profile }
      : { status: 'unverified' };
  } catch {
    return { status: 'unavailable' };
  }
}

function profileUrl(username: string): URL {
  const configured: unknown = import.meta.env.VITE_REMOTE_RELAY_URL;
  const relayUrl = typeof configured === 'string' ? configured : '';
  const base = relayUrl.trim();
  const url = new URL(base.length > 0 ? base : DEFAULT_RELAY_URL);
  if (url.protocol === 'wss:') url.protocol = 'https:';
  if (url.protocol === 'ws:') url.protocol = 'http:';
  url.pathname = `/v1/handles/${encodeURIComponent(username)}/profile`;
  url.search = '';
  url.hash = '';
  return url;
}
