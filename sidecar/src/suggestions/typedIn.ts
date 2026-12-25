import type { SessionSummary } from '@droidex/protocol';
import type { HistoryPersistence } from '../HistoryPersistence.js';
import type { TypedMessage } from '../library/learnedMemories.js';
import type { TypedPromptsOf } from './tasks/typedMessages.js';

export interface TypedHistoryHost {
  history: () => Partial<Pick<HistoryPersistence, 'typedMessages' | 'reconcileSessionFilePaths'>>;
  liveSessionFile: (providerSessionId: string) => string | undefined;
}

/** What the user typed in these chats, oldest first. Undefined without a history to read, or once `signal` ends. */
export async function typedIn(
  host: TypedHistoryHost,
  chats: readonly Pick<SessionSummary, 'providerSessionId'>[],
  wanted: TypedPromptsOf[],
  signal: AbortSignal,
): Promise<TypedMessage[] | undefined> {
  const history = host.history();
  // The index reads an open chat's transcript only when told where it is.
  const open = chats.flatMap(({ providerSessionId }) => {
    const path = providerSessionId && host.liveSessionFile(providerSessionId);
    return path ? [{ providerSessionId, path }] : [];
  });
  if (open.length > 0) await history.reconcileSessionFilePaths?.(open);
  while (!signal.aborted) {
    const reply = await history.typedMessages?.(wanted);
    if (!reply) return undefined;
    if (!reply.pending) return reply.messages;
  }
  return undefined;
}
