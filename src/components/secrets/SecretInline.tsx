import { AnimatePresence } from 'framer-motion';
import type { PendingSecret } from '../../hooks/storeSessionInteractions';
import { shallowEqual, useStoreSelector, type AppState } from '../../hooks/useStore';
import { PROVIDER_LABELS } from '../../features/providers/providerIdentity';
import { DockedCard } from '../DockedCard';
import { SecretConnectionCard } from './SecretConnectionCard';
import { SecretRequestCard } from './SecretRequestCard';
import { SecretRunCard } from './SecretRunCard';
import { SignInCard } from './SignInCard';

/**
 * The secret a chat is waiting on, in the same docked family as the approval
 * and question cards. Like them, the oldest request is the one on screen. The
 * card retires when the sidecar sends `interaction.cancelled`. That happens after
 * the desktop app applies an answer, or when the turn or chat ends first.
 */
export default function SecretInline({ appSessionId }: { appSessionId: string }) {
  const { pending, agent } = useStoreSelector((current) => {
    const sessions: Partial<AppState['sessions']> = current.sessions;
    const { provider = 'droid', teammate } = sessions[appSessionId] ?? {};
    return {
      pending: current.pendingSecrets[appSessionId]?.[0],
      agent: teammate?.name ?? PROVIDER_LABELS[provider],
    };
  }, shallowEqual);

  return (
    <AnimatePresence mode="wait">
      {pending && (
        <DockedCard key={pending.requestId}>
          <SecretCard pending={pending} agent={agent} />
        </DockedCard>
      )}
    </AnimatePresence>
  );
}

function SecretCard({ pending, agent }: { pending: PendingSecret; agent: string }) {
  switch (pending.kind) {
    case 'request':
      return <SecretRequestCard request={pending} agent={agent} />;
    case 'run':
      return <SecretRunCard run={pending} agent={agent} />;
    case 'connection':
      return <SecretConnectionCard connection={pending} agent={agent} />;
    case 'sign-in':
      return <SignInCard signIn={pending} agent={agent} />;
  }
}
