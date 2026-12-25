import { useEffect, useRef } from 'react';
import { BOT_AGENT_ID, type OutsideSecretCard } from '@droidex/protocol';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { Dialog, DialogTitle } from '../ui/Dialog';
import { SecretConnectionCard } from './SecretConnectionCard';
import { SecretRequestCard } from './SecretRequestCard';
import { SecretRunCard } from './SecretRunCard';

/* The cards of agents outside DROIDEX and of Bot, in arrival order: the same cards a chat
   shows, so answering one goes to the desktop app exactly as in a chat. The
   sheet holds one card and closes once it is answered: a card that slid into
   its place could otherwise take a second click meant for the first. */
export default function OutsideSecretsSheet() {
  const dispatch = useStoreDispatch();
  const { card, waiting } = useStoreSelector(
    (state) => ({ card: state.outsideSecrets.at(0), waiting: state.outsideSecrets.length }),
    (a, b) => a.card === b.card && a.waiting === b.waiting,
  );
  const openedOn = useRef(card?.requestId);
  const hide = () => {
    dispatch({ type: 'SHOW_OUTSIDE_SECRETS', shown: false });
  };
  useEffect(() => {
    if (card && card.requestId !== openedOn.current)
      dispatch({ type: 'SHOW_OUTSIDE_SECRETS', shown: false });
  }, [card, dispatch]);
  if (!card || card.requestId !== openedOn.current) return null;
  const more = waiting > 1 ? `${String(waiting - 1)} more waiting` : '';
  const from = card.agent.id === BOT_AGENT_ID ? '' : 'Outside DROIDEX';

  return (
    <Dialog onClose={hide} size="form" className="px-2 pb-2 pt-5">
      <div className="flex items-baseline gap-2 px-4">
        <DialogTitle className="min-w-0 flex-1 truncate">{card.agent.name}</DialogTitle>
        <span className="shrink-0 text-caption tabular-nums text-muted">
          {[from, more].filter(Boolean).join(' · ')}
        </span>
      </div>
      <OutsideCard card={card} />
    </Dialog>
  );
}

function OutsideCard({ card }: { card: OutsideSecretCard }) {
  const agent = card.agent.name;
  switch (card.kind) {
    case 'request':
      return <SecretRequestCard request={card} agent={agent} />;
    case 'run':
      return <SecretRunCard run={card} agent={agent} />;
    case 'connection':
      return <SecretConnectionCard connection={card} agent={agent} />;
  }
}
