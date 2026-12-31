import { CornerDownLeft } from '@droidex/icons';
import { bot } from '../../../features/bot/bot';
import { changeTeammate, useTeammates } from '../../../features/teammates/client';
import { useOffer } from '../../../features/teammates/offer';
import {
  OfferCard,
  offerFace,
  type OfferAnswer,
  type OfferStep,
} from '../../../features/teammates/OfferCard';
import { reactBot } from '../botReactions';
import { attempt } from './act';
import { cancelReply, setBotUi } from './botUi';
import { useOpenTeammate } from './TeammateTurn';
import type { OfferMessage } from './thread';

/** A teammate the bot offers you, from what it saw in your chats to one that knows how you like it. */
export function OfferItem({
  message,
  asked,
  name,
}: {
  message: OfferMessage;
  /** You have written to it already. */
  asked: boolean;
  /** The bot's. */
  name: string;
}) {
  const { id: messageId, chats, tryOn } = message;
  const { id } = message.teammate;
  const saved = useTeammates((all) => all.teammates).find((one) => one.id === id);
  const loaded = useTeammates((all) => all.loaded);
  const offer = useOffer(saved ? { ...message, teammate: saved } : message);
  const step: OfferStep = saved
    ? 'added'
    : message.step === 'added' && loaded
      ? 'removed'
      : message.step;

  const answer = async (which: OfferAnswer) => {
    if (which === 'notNow') cancelReply();
    await attempt(bot.answerProposal({ messageId, answer: which }));
  };
  const add = async () => {
    cancelReply();
    if (await changeTeammate(offer.tailored)) reactBot(offerFace(id), { kind: 'hop' });
  };

  return (
    <OfferCard
      offer={offer}
      step={step}
      chats={chats}
      addLabel={`Add ${offer.teammate.name}`}
      declinedNote="I won’t bring it up for a month."
      tell={
        <button
          type="button"
          onClick={() => {
            setBotUi({ replyTo: messageId });
          }}
          className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-prose text-secondary transition-colors duration-quick ease-out hover:bg-elevated"
        >
          <span className="min-w-0 flex-1 truncate">Tell {name} what to change</span>
          <CornerDownLeft className="size-icon-sm shrink-0 text-muted" aria-hidden="true" />
        </button>
      }
      tryOn={tryOn}
      tried={asked}
      onTry={(request) => void attempt(bot.sendHomeMessage(`@${offer.teammate.name} ${request}`))}
      onAnswer={answer}
      onAdd={add}
      onOpen={useOpenTeammate(id)}
    />
  );
}
