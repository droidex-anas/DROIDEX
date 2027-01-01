import { z } from 'zod/v3';
import { pcIdSchema, pcKindSchema, type PcKind } from './link.js';

// What the window asks about the user's linked PCs, and what it is told. This goes
// over Electron's private line to the engine, never over the bridge, which a phone
// shares.

const onePc = { id: pcIdSchema };

export const yourPcsRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('state') }),
  z.object({ type: z.literal('invite'), kind: pcKindSchema }),
  z.object({ type: z.literal('join'), link: z.string().max(500) }),
  z.object({ type: z.literal('allow'), ...onePc }),
  z.object({ type: z.literal('remove'), ...onePc }),
  z.object({ type: z.literal('control'), ...onePc, allowed: z.boolean() }),
  z.object({ type: z.literal('ping'), ...onePc }),
  z.object({ type: z.literal('leave') }),
]);
export type YourPcsRequest = z.infer<typeof yourPcsRequestSchema>;

export interface YourPcs {
  /** This PC's name and kind. */
  name: string;
  kind: PcKind;
  pcs: {
    id: string;
    name: string;
    kind: PcKind;
    /** Whether it answered when last asked. Null until it was. */
    isOn: boolean | null;
    /** Whether it may control this PC. Never true for a worker. */
    canControl: boolean;
  }[];
  /** Computers that used a link made here and wait for Allow. */
  waiting: { id: string; name: string }[];
  /** This PC is using a link: it looks for the other computer, or waits for Allow there. */
  joining: 'connecting' | 'waiting' | null;
  /** The computer this one joined through took it off the list. It needs a new link to come back. */
  isRemoved: boolean;
  /** Why the links can't be used, such as a key that can't be read. `leave` starts over. */
  problem: string | null;
}

/** What each request answers. */
export interface YourPcsAnswers {
  /** What is known now. The PCs are then asked whether they are on, and changes are pushed. */
  state: YourPcs;
  /** The link, which works once and for ten minutes. `note` says who won't see the new PC. */
  invite: { link: string; note: string | null };
  /** The computer joined, and the kind it gave this PC. Comes after Allow. */
  join: { name: string; kind: PcKind };
  /** `untold` names the PCs that are off and learn of it later. */
  allow: { untold: string[] };
  /**
   * Also turns away a computer that waits. `untold` are off and learn of it later.
   * `linkedThere` were on the list only through the removed PC, and still obey it.
   */
  remove: { untold: string[]; linkedThere: string[] };
  control: null;
  ping: { ms: number };
  leave: null;
}

export type YourPcsReply<T = YourPcsAnswers[keyof YourPcsAnswers]> =
  | { ok: true; value: T }
  | { ok: false; error: string };
