// Loaded into the engine of a copy. Runs a command on another PC as run_on does in a
// chat, with the engine's own RemoteRuns but without a harness.
import { z } from 'zod';
import { errMsg } from '../../errors.js';
import { RemoteRuns } from '../../runs/runClient.js';

const askedSchema = z.object({
  type: z.literal('copy.run'),
  id: z.string(),
  pc: z.string(),
  folder: z.string(),
  command: z.string(),
});

const original = Object.getOwnPropertyDescriptor(RemoteRuns.prototype, 'resumePending')
  ?.value as () => Promise<void>;
RemoteRuns.prototype.resumePending = function (this: RemoteRuns) {
  process.on('message', (message) => {
    const asked = askedSchema.safeParse(message);
    if (!asked.success) return;
    const { id, pc, folder, command } = asked.data;
    this.start('copy', { pc, command, folder }).then(
      (result) => process.send?.({ type: 'copy.ran', id, ok: true, text: JSON.stringify(result) }),
      (error: unknown) => process.send?.({ type: 'copy.ran', id, ok: false, text: errMsg(error) }),
    );
  });
  return original.call(this);
};
