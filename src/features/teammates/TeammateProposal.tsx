import { useMemo, useState } from 'react';
import type { TranscriptEvent } from '@droidex/protocol';
import {
  tailoredHabitsSchema,
  tailoredQuestionsSchema,
  teammateSchema,
} from '@droidex/protocol/wire';
import { attempt } from '../../components/bots/chat/act';
import { reactBot } from '../../components/bots/botReactions';
import { Button } from '../../components/ui/Button';
import { useStoreApi, useStoreDispatch } from '../../hooks/useStore';
import { promptTextWithTools, teammateTag } from '../../lib/appTools';
import { newQueueId } from '../../lib/promptQueue';
import { toolResult } from '../../lib/tools';
import { bot } from '../bot/bot';
import { orToast, removeTeammate, saveTeammate, useTeammates } from './client';
import { useOffer, type Offered } from './offer';
import { OfferCard, offerFace, type OfferStep } from './OfferCard';
import { TeammateDialog } from './TeammateDialog';

/** A teammate an agent proposes, for the user to add with one click. */
export function TeammateProposal({
  call,
  result,
}: {
  call: TranscriptEvent;
  result: TranscriptEvent;
}) {
  const proposal = useMemo(() => {
    const { proposed, saved, start, habits = [], questions = [] } = toolResult(result.text);
    const teammate = teammateSchema.safeParse(proposed);
    const liked = tailoredHabitsSchema.safeParse(habits);
    const asked = tailoredQuestionsSchema.safeParse(questions);
    return teammate.success && liked.success && asked.success
      ? {
          offered: { teammate: teammate.data, habits: liked.data, questions: asked.data },
          start: typeof start === 'string' ? start.trim() : '',
          wasAdded: saved === 'added',
        }
      : null;
  }, [result.text]);
  return proposal && <Proposal {...proposal} appSessionId={call.appSessionId} />;
}

function Proposal({
  offered,
  start,
  wasAdded,
  appSessionId,
}: {
  offered: Offered;
  /** What it does first, when what the user asked for waits for it. */
  start: string;
  /** The agent added it itself, as the user asked. */
  wasAdded: boolean;
  appSessionId: string;
}) {
  const dispatch = useStoreDispatch();
  const send = useSend(appSessionId);
  const { id } = offered.teammate;
  const saved = useTeammates((all) => all.teammates).find((one) => one.id === id);
  const loaded = useTeammates((all) => all.loaded);
  const offer = useOffer(saved ? { ...offered, teammate: saved } : offered);
  const [changing, setChanging] = useState(false);
  // Until the list is here it may already hold it, and the card would fold before your eyes.
  if (!loaded) return <div className="h-24" aria-busy="true" />;
  let step: OfferStep = wasAdded ? 'removed' : 'ready';
  if (offer.declined) step = 'declined';
  if (saved) step = 'added';
  const label = start ? 'Add and start' : `Add ${offer.teammate.name}`;

  const add = async (next = offer.tailored) => {
    await saveTeammate(next);
    reactBot(offerFace(id), { kind: 'hop' });
    if (start) send(`@${next.name} is on the team. ${start}`);
  };

  return (
    <div className="w-full max-w-chat-card">
      <OfferCard
        offer={offer}
        step={step}
        start={start}
        addLabel={label}
        actions={
          <Button
            variant="ghost"
            onClick={() => {
              setChanging(true);
            }}
          >
            Change
          </Button>
        }
        onAsk={(request) => {
          send(
            promptTextWithTools(`@${offer.teammate.name} ${request}`, [
              teammateTag(offer.teammate),
            ]),
          );
        }}
        onAdd={async () => {
          await orToast(add());
        }}
        onAnswer={async (answer) => {
          if (saved) {
            await orToast(removeTeammate(id));
            return;
          }
          offer.setDeclined(answer === 'notNow');
        }}
        onOpen={() => {
          dispatch({ type: 'OPEN_TEAMMATES', teammateId: id });
        }}
      />
      {changing && (
        <TeammateDialog
          proposal={{ teammate: offer.tailored, label, add }}
          onClose={() => {
            setChanging(false);
          }}
        />
      )}
    </div>
  );
}

/** Sends what the user would write themselves, into the chat the proposal came in. */
function useSend(appSessionId: string): (text: string) => void {
  const { getState } = useStoreApi();
  const dispatch = useStoreDispatch();
  return (text) => {
    const { sessions } = getState();
    const chat = Object.hasOwn(sessions, appSessionId) ? sessions[appSessionId] : undefined;
    if (!chat || chat.sessionPurpose === 'bot') {
      void attempt(bot.sendHomeMessage(text));
      return;
    }
    // The queue sends it at once, or when the turn that proposed it has ended.
    dispatch({
      type: 'QUEUE_PROMPT',
      appSessionId,
      prompt: { id: newQueueId(), text, skills: [], files: [] },
    });
  };
}
