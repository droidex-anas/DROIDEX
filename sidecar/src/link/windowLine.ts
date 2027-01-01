import { z } from 'zod';
import { yourPcsRequestSchema } from '@droidex/protocol/wire';
import type { YourPcs, YourPcsReply } from '@droidex/protocol/wire';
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
export function answerWindow(host: Pick<LinkHost, 'handle'>): void {
  const answer = async (request: unknown): Promise<YourPcsReply> => {
    const asked = yourPcsRequestSchema.safeParse(request);
    if (!asked.success) return { ok: false, error: 'This is not a valid request.' };
    try {
      return { ok: true, value: await host.handle(asked.data) };
    } catch (error) {
      return { ok: false, error: errMsg(error) };
    }
  };
  process.on('message', (message: unknown) => {
    const asked = askedSchema.safeParse(message);
    if (!asked.success) return;
    const { id, request } = asked.data;
    void answer(request).then((reply) => {
      if (process.connected) process.send?.({ type: 'yourPcs.reply', id, reply });
    });
  });
}

export function pushToWindow(state: YourPcs): void {
  if (process.connected) process.send?.({ type: 'yourPcs.changed', state });
}
