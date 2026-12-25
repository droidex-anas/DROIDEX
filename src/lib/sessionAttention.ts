import type { PermissionRequest, SessionQuestion } from '@droidex/protocol';
import type { PendingSecret } from '../hooks/storeSessionInteractions';
import { isSecretApproval } from './secrets';

// A session "needs attention" when it is blocked on the user rather than the
// model: a pending approval, a pending AskUser question, or a secret it asked
// for. Pending requests are keyed by session, so this selector answers it per
// chat and the sidebar can signal work waiting in a background session. A
// step waiting to use a secret reads as an approval; a secret to paste or a site
// to sign in to reads as a question. A question asked while the agent works blocks nothing, so
// it counts once the turn is over.
export type SessionAttentionKind = 'approval' | 'question';

export function sessionAttention(
  appSessionId: string,
  pendingPermissions: Record<string, PermissionRequest[] | undefined>,
  pendingQuestions: Record<string, SessionQuestion[] | undefined>,
  pendingSecrets: Record<string, PendingSecret[] | undefined>,
  live: boolean,
): SessionAttentionKind | null {
  const secrets = pendingSecrets[appSessionId] ?? [];
  const isApproval = secrets.length > 0 && isSecretApproval(secrets[0]);
  if (pendingPermissions[appSessionId]?.length || isApproval) return 'approval';
  const waits = pendingQuestions[appSessionId]?.some((asked) => !(asked.whileWorking && live));
  if (waits || secrets.length) return 'question';
  return null;
}
