import { useState } from 'react';
import { quoteWords } from '../../lib/quoteWords';
import { Popover, type PopoverProps } from '../ui/Popover';
import { CompactComposer } from './CompactComposer';

function ReplyBox({
  quote,
  reply,
  onDone,
}: {
  quote: string;
  reply: string;
  onDone: (reply: string) => void;
}) {
  const [text, setText] = useState(reply);
  return (
    <CompactComposer
      value={text}
      onChange={setText}
      onSend={() => {
        onDone(text.trim());
      }}
      canSend
      autoFocus
      placeholder="Reply, or leave empty to just quote"
      label="Reply to the quote"
      sendLabel="Add to the message"
      className="bg-raised"
      above={
        <div className="mx-1.5 mt-1.5 rounded-md bg-text/5 px-2.5 py-1.5">
          <p className="line-clamp-2 break-words text-body text-muted">{quoteWords(quote)}</p>
        </div>
      }
    />
  );
}

/** Where a part of the chat is answered, right beside it. What is written goes into the draft with it. */
export default function QuoteReply({
  quote,
  reply = '',
  onDone,
  ...popover
}: Pick<PopoverProps, 'open' | 'onClose' | 'anchorRef' | 'anchorPoint' | 'placement'> & {
  quote: string;
  reply?: string | undefined;
  onDone: (reply: string) => void;
}) {
  return (
    <Popover {...popover} label="Quote" width={320}>
      <ReplyBox quote={quote} reply={reply} onDone={onDone} />
    </Popover>
  );
}
