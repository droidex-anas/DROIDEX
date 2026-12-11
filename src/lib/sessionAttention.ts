import type { PermissionRequest, SessionQuestion } from '@droidex/protocol';
import type { PendingSecret } from '../hooks/storeSessionInteractions';

// A session "needs attention" when it is blocked on the user rather than the
// model: a pending approval, a pending AskUser question, or a secret it asked
// for. Pending requests are keyed by session, so this selector answers it per
// chat and the sidebar can signal work waiting in a background session. A
// command waiting to run with a secret reads as an approval; a secret to paste
// reads as a question.
export type SessionAttentionKind = 'approval' | 'question';

export function sessionAttention(
  appSessionId: string,
  pendingPermissions: Record<string, PermissionRequest[] | undefined>,
  pendingQuestions: Record<string, SessionQuestion[] | undefined>,
  pendingSecrets: Record<string, PendingSecret[] | undefined>,
): SessionAttentionKind | null {
  const secrets = pendingSecrets[appSessionId] ?? [];
  if (pendingPermissions[appSessionId]?.length || secrets.some(({ kind }) => kind === 'run'))
    return 'approval';
  if (pendingQuestions[appSessionId]?.length || secrets.length) return 'question';
  return null;
}
