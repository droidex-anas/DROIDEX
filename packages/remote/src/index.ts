import type { SendLimits } from './tunnel';

export * from './crypto';
export * from './profile';
export * from './totp';
export * from './tunnel';
export * from './usage';

export const MAX_RELAY_FRAME_BYTES = 65_536;

export type BoundedJsonResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: 'too-large' | 'empty' | 'invalid-json' };

/** Reads and parses a UTF-8 JSON body up to `maxBytes`, cancelling the stream if it exceeds the cap. */
export async function readBoundedJson(
  source: {
    headers: { get(name: string): string | null };
    body: { getReader(): ReadableStreamDefaultReader<Uint8Array> } | null;
  },
  maxBytes: number,
): Promise<BoundedJsonResult> {
  const declaredLength = Number(source.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return { ok: false, reason: 'too-large' };
  }
  const reader = source.body?.getReader();
  if (!reader) return { ok: false, reason: 'empty' };
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    length += next.value.byteLength;
    if (length > maxBytes) {
      await reader.cancel();
      return { ok: false, reason: 'too-large' };
    }
    chunks.push(next.value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return {
      ok: true,
      value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
    };
  } catch {
    return { ok: false, reason: 'invalid-json' };
  }
}

export type RelayMessage =
  | {
      type: 'relay-ready';
      peerId: string;
      challenge: string;
      laptopOnline: boolean;
      /** What an approved browser may send. Older relays leave it out. */
      limits?: SendLimits;
    }
  | { type: 'host-auth'; publicKey: JsonWebKey; signature: string }
  | { type: 'host-ready' }
  | { type: 'authorize-peer'; peerId: string }
  | { type: 'disconnect-peer'; peerId: string }
  | { type: 'peer-open'; peerId: string }
  | { type: 'peer-close'; peerId: string }
  | { type: 'forward'; peerId?: string; deliveryId?: number; payload: unknown }
  | { type: 'received'; deliveryId: number }
  | { type: 'locked' };
