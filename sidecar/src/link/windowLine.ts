import { z } from 'zod';
import { yourPcsRequestSchema } from '@droidex/protocol/wire';
import type { YourPcs, YourPcsReply } from '@droidex/protocol/wire';
import type { DesktopChannelProcess } from '../desktopRequestChannel.js';
import { errMsg } from '../errors.js';
import type { LinkHost } from './linkHost.js';

const askedSchema = z.object({
  type: z.literal('yourPcs.request'),
  id: z.string(),
  request: z.unknown(),
});

/**
 * Answers this PC's own window. Requests only come over the private line from
 * Electron's main process, which takes them from the main window alone. The bridge
 * has no such command, so a phone, a linked PC and an agent can't ask.
 */
export function answerWindow(
  host: Pick<LinkHost, 'handle'>,
  channel: DesktopChannelProcess = process,
): void {
  const answer = async (request: unknown): Promise<YourPcsReply> => {
    try {
      return { ok: true, value: await host.handle(yourPcsRequestSchema.parse(request)) };
    } catch (error) {
      const isInvalid = error instanceof z.ZodError;
      return { ok: false, error: isInvalid ? 'This is not a valid request.' : errMsg(error) };
    }
  };
  channel.on('message', (message: unknown) => {
    const asked = askedSchema.safeParse(message);
    if (!asked.success) return;
    const { id, request } = asked.data;
    void answer(request).then((reply) => {
      tellMain(channel, { type: 'yourPcs.reply', id, reply });
    });
  });
}

export function pushToWindow(state: YourPcs, channel: DesktopChannelProcess = process): void {
  tellMain(channel, { type: 'yourPcs.changed', state });
}

function tellMain(channel: DesktopChannelProcess, message: object): void {
  if (channel.connected) channel.send?.(message);
}
