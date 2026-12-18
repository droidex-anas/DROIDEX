import { HANDLE_PATTERN } from '../../packages/remote/src/index';

/** The laptop key fingerprint a pairing link carries in its fragment. */
export const PIN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function pairingLink(origin: string, handle: string, pin: string): string {
  return `${origin}/${handle}#key=${pin}`;
}

/**
 * The path on this origin that opens what someone pasted: a username this
 * browser already paired, or a laptop's pairing link from any Remote origin.
 * An app on an iPhone Home Screen keeps its own storage, so it pairs from a
 * pasted link. Returns null for anything else.
 */
export function pastedPairingPath(input: string): string | null {
  const text = input.trim();
  const handle = text.replace(/^@/, '');
  if (HANDLE_PATTERN.test(handle)) return `/${handle}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const [linked, ...rest] = url.pathname.split('/').filter(Boolean);
  const pin = new URLSearchParams(url.hash.slice(1)).get('key');
  if (!linked || rest.length > 0 || !HANDLE_PATTERN.test(linked)) return null;
  if (!pin || !PIN_PATTERN.test(pin)) return null;
  return `/${linked}#key=${pin}`;
}
