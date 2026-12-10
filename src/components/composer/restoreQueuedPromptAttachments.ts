import type { QueuedPrompt } from '../../lib/promptQueue';
import { isDurableAttachmentPath } from '../../lib/fileKind';
import type { DroidexApi } from '../../lib/desktopContract';
import type { AppState } from '../../hooks/useStore';

export type QueuedPromptRestore = 'ready' | 'unavailable';

/**
 * Moves a queued prompt's pins into the composer before the queue entry is
 * removed. If delivery, deletion, or a chat switch wins while the transfer is in
 * flight, committing the same paths is the exact inverse transfer, so the pins
 * the queue or transcript still owns cannot be deleted with the composer draft.
 */
export async function restoreQueuedPromptAttachments({
  appSessionId,
  prompt,
  api,
  readState,
}: {
  appSessionId: string;
  prompt: QueuedPrompt;
  api: Pick<DroidexApi, 'restoreAttachments' | 'commitAttachments'>;
  readState: () => AppState;
}): Promise<QueuedPromptRestore> {
  const ownedPaths = prompt.files.filter(isDurableAttachmentPath);
  if (ownedPaths.length === 0) return 'ready';
  await api.restoreAttachments(ownedPaths);

  const state = readState();
  const stillQueued = (state.promptQueue[appSessionId] ?? []).some(
    (candidate) => candidate.id === prompt.id,
  );
  const stillActive = state.activeAppSessionId === appSessionId;
  if (stillQueued && stillActive) return 'ready';

  await api.commitAttachments(ownedPaths);
  return 'unavailable';
}
