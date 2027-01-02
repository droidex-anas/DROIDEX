import { HANDLE_PATTERN } from './profile';

export interface PairingLink {
  handle: string;
  /** The laptop's key fingerprint. A bare username has none. */
  pin?: string;
  /** Stands in for the authenticator code once. */
  invite?: string;
}

// A key fingerprint and an invite are both 32 bytes in base64url.
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** The fragment carries the key and the invite, since browsers never send it to a server. */
export function pairingLink(origin: string, handle: string, pin: string, invite?: string): string {
  return `${origin}/${handle}#key=${pin}${invite ? `&once=${invite}` : ''}`;
}

/**
 * Reads what someone scanned or pasted: a laptop's pairing link from any Remote
 * origin, or the username of one already paired. Returns null for anything else.
 */
export function readPairingLink(input: string): PairingLink | null {
  const text = input.trim();
  const handle = text.replace(/^@/, '');
  if (HANDLE_PATTERN.test(handle)) return { handle };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const [linked, ...rest] = url.pathname.split('/').filter(Boolean);
  if (!linked || rest.length > 0 || !HANDLE_PATTERN.test(linked)) return null;
  const fragment = new URLSearchParams(url.hash.slice(1));
  const pin = fragment.get('key');
  const invite = fragment.get('once');
  if (!pin || !SECRET_PATTERN.test(pin)) return null;
  return { handle: linked, pin, ...(invite && SECRET_PATTERN.test(invite) ? { invite } : {}) };
}
