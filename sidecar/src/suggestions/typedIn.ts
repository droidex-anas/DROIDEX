import type { SessionSummary } from '@droidex/protocol';
import type { HistoryPersistence } from '../HistoryPersistence.js';
import type { TypedMessage } from '../library/learnedMemories.js';
import { isHidden } from '../sidebar/chatOrganization.js';
import type { SuggestedTasksHost } from './tasks/SuggestedTasks.js';
import type { TypedPromptsOf } from './tasks/typedMessages.js';

export interface TypedHistoryHost {
  history: () => Partial<Pick<HistoryPersistence, 'typedMessages' | 'reconcileSessionFilePaths'>>;
  liveSessionFile: (providerSessionId: string) => string | undefined;
}

/** The user's own chats in a folder, newest first. */
export const ownChats = (
  host: Pick<SuggestedTasksHost, 'chats' | 'organization' | 'isOwnChat'>,
  since: number,
): SessionSummary[] =>
  host
    .chats()
    .filter(
      (chat) =>
        chat.cwd &&
        chat.workspaceKind !== 'none' &&
        chat.updatedAt > since &&
        host.isOwnChat(chat) &&
        !isHidden(host.organization(chat.appSessionId)),
    )
    .sort((left, right) => right.updatedAt - left.updatedAt);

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
