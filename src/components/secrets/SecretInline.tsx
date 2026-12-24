import { AnimatePresence } from 'framer-motion';
import { shallowEqual, useStoreSelector, type AppState } from '../../hooks/useStore';
import { PROVIDER_LABELS } from '../../features/providers/providerIdentity';
import { DockedCard } from '../DockedCard';
import { SecretRequestCard } from './SecretRequestCard';
import { SecretRunCard } from './SecretRunCard';

/**
 * The secret a chat is waiting on, in the same docked family as the approval
 * and question cards. Like them, the oldest request is the one on screen. The
 * card retires when the sidecar sends `interaction.cancelled`. That happens after
 * the desktop app applies an answer, or when the turn or chat ends first.
 */
export default function SecretInline({ appSessionId }: { appSessionId: string }) {
  const { pending, provider } = useStoreSelector((current) => {
    const sessions: Partial<AppState['sessions']> = current.sessions;
    return {
      pending: current.pendingSecrets[appSessionId]?.[0],
      provider: sessions[appSessionId]?.provider,
    };
  }, shallowEqual);
  const agent = PROVIDER_LABELS[provider ?? 'droid'];

  return (
    <AnimatePresence mode="wait">
      {pending && (
        <DockedCard key={pending.requestId}>
          {pending.kind === 'request' ? (
            <SecretRequestCard request={pending} agent={agent} />
          ) : (
            <SecretRunCard run={pending} agent={agent} />
          )}
        </DockedCard>
      )}
    </AnimatePresence>
  );
}
