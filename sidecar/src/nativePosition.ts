import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

/**
 * How far a chat's transcript covers the session file its provider keeps,
 * stored as a line of the transcript itself so both are always written together.
 */
export interface NativePosition {
  type: 'native_position';
  bytes: number;
  /** Of what stands right before `bytes`, so a rewritten file is told apart. */
  hash: string;
  /** Set after a DROIDEX turn. What follows is new only from the next prompt on. */
  turnEndedAt?: number;
}

export async function nativePositionAt(
  path: string,
  bytes: number,
  turnEndedAt?: number,
): Promise<NativePosition> {
  const before = Buffer.alloc(Math.min(bytes, 1024));
  const file = await open(path, 'r');
  try {
    await file.read(before, 0, before.length, bytes - before.length);
  } finally {
    await file.close();
  }
  const hash = createHash('sha256').update(before).digest('hex');
  return { type: 'native_position', bytes, hash, ...(turnEndedAt ? { turnEndedAt } : {}) };
}
