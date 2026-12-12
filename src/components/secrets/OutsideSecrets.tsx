import { lazy, Suspense, useEffect, useRef, type MouseEvent } from 'react';
import { AnimatePresence } from 'framer-motion';
import { SquareTerminal } from '@droidex/icons';
import type { OutsideSecretCard } from '@droidex/protocol';
import { useStoreApi, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { isRemoteClient, notify } from '../../lib/desktop';
import { OUTSIDE_SECRETS_NOTIFICATION } from '../../lib/secrets';
import { Badge } from '../ui/Badge';
import { Row } from '../ui/Row';

/* Cards from agents outside DROIDEX: a Claude Code or Codex CLI in the user's
   own terminal. They belong to no chat, so they wait behind a sidebar row and
   a notification, and open in a sheet (OutsideSecretsSheet). */

const OutsideSecretsSheet = lazy(() => import('./OutsideSecretsSheet'));

/** Raises the banners, and loads the sheet only once a card is open in it. */
export function OutsideSecrets() {
  const shown = useStoreSelector(
    // A paired browser has no vault, so its cards could never be answered there.
    (state) => state.outsideSecretsShown && state.outsideSecrets.length > 0 && !isRemoteClient(),
  );
  useOutsideSecretNotifications();
  return (
    <AnimatePresence>
      {shown && (
        <Suspense key="outside-secrets" fallback={null}>
          <OutsideSecretsSheet />
        </Suspense>
      )}
    </AnimatePresence>
  );
}

/** The sidebar row that says an outside agent is waiting, and opens its cards. */
export function OutsideSecretsRow({ onMouseDown }: { onMouseDown?: (event: MouseEvent) => void }) {
  const dispatch = useStoreDispatch();
  const { name, waiting } = useStoreSelector(
    (state) => ({
      name: state.outsideSecrets.at(0)?.agent.name,
      waiting: state.outsideSecrets.length,
    }),
    (a, b) => a.name === b.name && a.waiting === b.waiting,
  );
  // A paired browser has no vault, so its cards could never be answered there.
  if (!name || isRemoteClient()) return null;
  return (
    <Row
      icon={<SquareTerminal className="size-icon-md" />}
      label={`${name} is waiting`}
      trailing={
        <Badge tone="warning" className="-my-0.5 tabular-nums">
          {waiting}
        </Badge>
      }
      onClick={() => {
        dispatch({ type: 'SHOW_OUTSIDE_SECRETS', shown: true });
      }}
      onMouseDown={onMouseDown}
    />
  );
}

// One banner per card. Clicking it opens the sheet, whether or not the
// window was in front; a card already on screen raises none.
function useOutsideSecretNotifications() {
  const store = useStoreApi();
  const notified = useRef(new Set<string>());

  useEffect(() => {
    const review = () => {
      const { outsideSecrets, outsideSecretsShown } = store.getState();
      const open = new Set(outsideSecrets.map((card) => card.requestId));
      for (const id of notified.current) if (!open.has(id)) notified.current.delete(id);
      for (const card of outsideSecrets) {
        if (notified.current.has(card.requestId)) continue;
        notified.current.add(card.requestId);
        if (outsideSecretsShown && card === outsideSecrets[0]) continue;
        notify(`${card.agent.name} is waiting`, bannerText(card), {
          appSessionId: OUTSIDE_SECRETS_NOTIFICATION,
        }).catch(() => undefined);
      }
    };
    review();
    return store.subscribe(review);
  }, [store]);
}

// Names the secret, never the command's arguments, which can carry
// repository names or paths onto a lock screen.
function bannerText(card: OutsideSecretCard): string {
  if (card.kind === 'request') return `It asks for ${card.name}.`;
  const names = [...card.secrets, ...(card.stdin ? [card.stdin] : [])];
  return `It wants to run a command with ${names.join(', ')}.`;
}
