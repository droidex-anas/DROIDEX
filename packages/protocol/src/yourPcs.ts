import { z } from 'zod/v3';
import { pcIdSchema, type PcKind } from './link.js';

// What the window asks about the user's linked PCs, and what it is told. This goes
// over Electron's private line to the engine, never over the bridge, which a phone
// shares.

const onePc = { id: pcIdSchema };

export const yourPcsRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('state') }),
  z.object({ type: z.literal('showCode') }),
  z.object({ type: z.literal('hideCode') }),
  z.object({ type: z.literal('find'), code: z.string().max(20) }),
  z.object({ type: z.literal('add') }),
  z.object({ type: z.literal('dropFound') }),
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
  /**
   * The code that links this PC with a computer, while it shows one. `code` is null until
   * there is one. `by` is the computer that typed it and now asks its user.
   */
  showing: { code: string | null; by: string | null } | null;
  /** The computer this one joined through took it off the list. It needs a new code to come back. */
  isRemoved: boolean;
  /** Why the links can't be used, such as a key that can't be read. `leave` starts over. */
  problem: string | null;
}

/** What each request answers. */
export interface YourPcsAnswers {
  /** What is known now. The PCs are then asked whether they are on, and changes are pushed. */
  state: YourPcs;
  /**
   * The computer that added this PC, or null after `hideCode`. A code works once and for ten
   * minutes, and is then replaced.
   */
  showCode: { name: string } | null;
  hideCode: null;
  /** The PC that shows the code. `note` says who won't see it. Drops what was found before. */
  find: { name: string; kind: PcKind; note: string | null };
  /** Adds the PC that was found. `untold` names the PCs that are off and learn of it later. */
  add: { id: string; name: string; kind: PcKind; untold: string[] };
  /** The PC that was found shows a new code. */
  dropFound: null;
  /**
   * `untold` are off and learn of it later. `linkedThere` were on the list only through the
   * removed PC, and still obey it.
   */
  remove: { untold: string[]; linkedThere: string[] };
  control: null;
  ping: { ms: number };
  leave: null;
}

export type YourPcsReply<T = YourPcsAnswers[keyof YourPcsAnswers]> =
  | { ok: true; value: T }
  | { ok: false; error: string };
