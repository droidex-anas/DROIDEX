import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  createDesktopRequestChannel,
  type DesktopChannelProcess,
} from '../desktopRequestChannel.js';

/** What linked computers share for counting. The user ID opens nothing. */
export const sharedUserSchema = z.object({
  /** Null while this PC has none, or may not use its own because it is still joining. */
  userId: z.string().uuid().nullable(),
  /** A later round wins. */
  idRound: z.number().int().min(0),
  isCounting: z.boolean(),
  switchRound: z.number().int().min(0),
});
export type SharedUser = z.infer<typeof sharedUserSchema>;

export interface UserLinks {
  /**
   * `joined`: with at least one other computer. `alone`: the others were removed here.
   * `left`: this PC left, was removed or never had a link.
   */
  status: 'joining' | 'joined' | 'worker' | 'alone' | 'left';
  linkedPcs: number;
}

/** The user ID and the counting switch, which Electron's main process owns. */
export interface LinkedUser {
  follow: (links: UserLinks) => Promise<void>;
  /** Takes what is later from another computer, if given, and returns what this one has. */
  sync: (theirs: SharedUser | null) => Promise<SharedUser>;
  /** Called when the other computers have something to learn. */
  onChange: (listener: () => void) => void;
}

type Request = { op: 'follow'; links: UserLinks } | { op: 'sync'; theirs: SharedUser | null };
const resultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), user: sharedUserSchema.nullable() }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);
type Result = z.infer<typeof resultSchema>;

export function createDesktopLinkedUser(channel: DesktopChannelProcess = process): LinkedUser {
  const request = createDesktopRequestChannel<Request, Result>(
    {
      requestType: 'linkedUser.request',
      resultType: 'linkedUser.result',
      isResult: (result): result is Result => resultSchema.safeParse(result).success,
      limitMs: () => 30_000,
      unavailableMessage: 'The user ID is only available in the DROIDEX desktop app.',
      closedMessage: 'DROIDEX closed before the user ID was shared.',
      lateMessage: (_request, seconds) =>
        `DROIDEX did not answer about the user ID within ${String(seconds)} seconds.`,
    },
    channel,
  );
  const ask = async (wanted: Request) => {
    const result = await request({ id: randomUUID(), request: wanted });
    if (!result.ok) throw new Error(result.error);
    return result.user;
  };
  return {
    follow: async (links) => void (await ask({ op: 'follow', links })),
    sync: async (theirs) => sharedUserSchema.parse(await ask({ op: 'sync', theirs })),
    onChange: (listener) => {
      channel.on('message', (message: unknown) => {
        if ((message as { type?: unknown } | null)?.type === 'linkedUser.changed') listener();
      });
    },
  };
}
