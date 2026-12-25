import type { BotReceiptState } from '@droidex/protocol';
import { Button } from '../../ui/Button';
import { cn } from '../../ui/cn';
import { bot } from '../../../features/bot/bot';
import { StepText } from '../kit/StepText';
import { attempt } from './act';
import { readTime } from './chatTime';
import type { YourMessage } from './thread';

/** "Delivered", a beat after the text it is about, which rolls into "Read 2:03 PM" once the bot has it. */
export function Receipt({
  message: { delivery, readAt },
  arriving = false,
}: {
  message: YourMessage;
  arriving?: boolean;
}) {
  const word = delivery === 'delivered' ? 'Read' : 'Delivered';
  return (
    <StepText
      text={word}
      live={false}
      className={cn(
        'select-none pt-1.5 text-right text-caption text-muted',
        arriving && 'animate-fade-in-late',
      )}
    >
      <span className="font-semibold">{word}</span>
      {word === 'Read' && readAt !== undefined && ` ${readTime(readAt)}`}
    </StepText>
  );
}

const LOST: Partial<Record<BotReceiptState, string>> = {
  'not-delivered': 'Not delivered',
  refused: 'Not delivered',
  failed: 'Not delivered',
  unknown: 'May not have arrived',
};

/** Under a text that did not get there, and the way to send it again. */
export function NotDelivered({ message }: { message: YourMessage }) {
  const lost = LOST[message.delivery];
  if (!lost) return null;
  return (
    <p className="flex select-none items-center gap-2 self-end pt-1.5 text-caption text-danger">
      {lost}
      <Button
        size="sm"
        onClick={() => {
          void attempt(bot.sendHomeMessage(message.text));
        }}
      >
        Send again
      </Button>
    </p>
  );
}
