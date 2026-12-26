import type { SendLimits } from './tunnel';

export * from './crypto';
export * from './profile';
export * from './totp';
export * from './tunnel';
export * from './usage';

export const MAX_RELAY_FRAME_BYTES = 65_536;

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
