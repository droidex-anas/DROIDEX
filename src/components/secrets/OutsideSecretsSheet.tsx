import type { OutsideSecretCard } from '@droidex/protocol';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { Dialog, DialogTitle } from '../ui/Dialog';
import { SecretRequestCard } from './SecretRequestCard';
import { SecretRunCard } from './SecretRunCard';

/* The cards of agents outside DROIDEX, oldest first: the same cards a chat
   shows, so answering one goes to the desktop app exactly as in a chat. The
   sheet closes itself when the last card is answered. */
export default function OutsideSecretsSheet() {
  const dispatch = useStoreDispatch();
  const { card, waiting } = useStoreSelector(
    (state) => ({ card: state.outsideSecrets.at(0), waiting: state.outsideSecrets.length }),
    (a, b) => a.card === b.card && a.waiting === b.waiting,
  );
  if (!card) return null;
  const hide = () => {
    dispatch({ type: 'SHOW_OUTSIDE_SECRETS', shown: false });
  };

  return (
    <Dialog onClose={hide} size="form" className="px-2 pb-2 pt-5">
      <div className="flex items-baseline gap-2 px-4">
        <DialogTitle className="min-w-0 flex-1 truncate">{card.agent.name}</DialogTitle>
        <span className="shrink-0 text-caption tabular-nums text-muted">
          {waiting > 1 ? `${String(waiting - 1)} more waiting` : 'Outside DROIDEX'}
        </span>
      </div>
      <OutsideCard key={card.requestId} card={card} />
    </Dialog>
  );
}

function OutsideCard({ card }: { card: OutsideSecretCard }) {
  const agent = card.agent.name;
  return card.kind === 'request' ? (
    <SecretRequestCard request={card} agent={agent} />
  ) : (
    <SecretRunCard run={card} agent={agent} />
  );
}
