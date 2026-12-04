import { timingSafeEqual } from 'node:crypto';

/** Constant-time comparison for the shared bridge token. */
export function sameBridgeToken(received: string | null | undefined, expected: string): boolean {
  if (received === null || received === undefined) return false;
  const left = Buffer.from(received, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}
