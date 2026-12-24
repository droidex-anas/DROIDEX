import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useStoreSelector } from '../../hooks/useStore';
import { quoteWords } from '../../lib/quoteWords';
import { pushEscapeLayer } from '../ui/escapeStack';
import { Popover, type PopoverProps } from '../ui/Popover';
import { CompactComposer } from './CompactComposer';

function ReplyBox({
  quote,
  reply,
  onWrite,
  onDone,
  onCancel,
}: {
  quote: string;
  reply: string;
  onWrite: (reply: string) => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(reply);
  useEffect(() => pushEscapeLayer(onCancel), [onCancel]);
  return (
    <CompactComposer
      value={text}
      onChange={(next) => {
        setText(next);
        onWrite(next);
      }}
      onSend={onDone}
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

// Opened at a point, the box stays there while the chat scrolls on under it.
const PAGE = {
  get current() {
    return document.body;
  },
};

/**
 * Where a part of the chat is answered, right beside it. What is written goes
 * into the draft with it, also when the user moves on; only Escape drops it.
 */
export default function QuoteReply({
  open,
  onClose,
  anchorRef,
  anchorPoint,
  placement,
  quote,
  reply = '',
  onDone,
}: Pick<PopoverProps, 'open' | 'onClose' | 'anchorRef' | 'anchorPoint' | 'placement'> & {
  quote: string;
  reply?: string | undefined;
  onDone: (reply: string) => void;
}) {
  const settingsOpen = useStoreSelector((state) => state.settingsOpen);
  const shown = open && !settingsOpen;
  const written = useRef<string | null>(null);
  const done = () => {
    const text = written.current ?? reply;
    written.current = null;
    onDone(text.trim());
  };
  const keep = useEffectEvent(() => {
    if (written.current !== null) done();
  });
  // However it closes: a press elsewhere, another tab, or Settings over the chat.
  useEffect(() => {
    if (!shown) return;
    return () => {
      keep();
    };
  }, [shown]);
  return (
    <Popover
      open={shown}
      onClose={() => {
        if (written.current === null) onClose();
        else done();
      }}
      anchorRef={anchorRef}
      anchorPoint={anchorPoint}
      alignRef={anchorPoint && PAGE}
      placement={placement}
      label="Quote"
      width={320}
    >
      <ReplyBox
        quote={quote}
        reply={reply}
        onWrite={(next) => {
          written.current = next.trim() === reply ? null : next;
        }}
        onDone={done}
        onCancel={() => {
          written.current = null;
          onClose();
        }}
      />
    </Popover>
  );
}
