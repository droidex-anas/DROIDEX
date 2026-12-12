import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { shallowEqual, useStoreSelector, type AppState } from '../../hooks/useStore';
import { PROVIDER_LABELS } from '../../features/providers/providerIdentity';
import { inlineCardMotion } from '../inlineCardMotion';
import { SecretRequestCard } from './SecretRequestCard';
import { SecretRunCard } from './SecretRunCard';

/**
 * The secret a chat is waiting on, in the same docked family as the approval
 * and question cards. Like them, the oldest request is the one on screen. The
 * card retires when the sidecar sends `interaction.cancelled`. That happens after
 * the desktop app applies an answer, or when the turn or chat ends first.
 */
export default function SecretInline({ appSessionId }: { appSessionId: string }) {
  const reduceMotion = useReducedMotion();
  const { pending, provider } = useStoreSelector((current) => {
    const sessions: Partial<AppState['sessions']> = current.sessions;
    return {
      pending: current.pendingSecrets[appSessionId]?.[0],
      provider: sessions[appSessionId]?.provider,
    };
  }, shallowEqual);
  const agent = PROVIDER_LABELS[provider ?? 'droid'];

  return (
    <AnimatePresence>
      {pending && (
        <motion.div
          key={pending.requestId}
          {...inlineCardMotion(reduceMotion)}
          className="mb-2.5 overflow-hidden rounded-xl bg-raised shadow-lg"
        >
          {pending.kind === 'request' ? (
            <SecretRequestCard request={pending} agent={agent} />
          ) : (
            <SecretRunCard run={pending} agent={agent} />
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
