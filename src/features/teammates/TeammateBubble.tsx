import type { ComponentProps } from 'react';
import { BubbleShell } from '../../components/bots/chat/BotBubble';
import type { MessageBubbleView } from '../../components/transcript/messageBubble';
import { useShownTeammate } from './client';
import { TeammateFace } from './TeammateFace';

/** A text as in Bot's chat. The teammate's face stands beside its own, in the column's margin. */
export function TeammateBubble({ from, children }: ComponentProps<MessageBubbleView>) {
  const teammate = useShownTeammate();
  return (
    <div className="relative w-fit min-w-0 max-w-full">
      {from === 'bot' && teammate && (
        <span className="absolute -left-10 bottom-px">
          <TeammateFace look={teammate.look} size={28} />
        </span>
      )}
      <BubbleShell from={from} first last arriving={false} className="bot-prose px-3.5 py-2">
        {children}
      </BubbleShell>
    </div>
  );
}
