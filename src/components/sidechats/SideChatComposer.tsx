import { useState, type ReactNode } from 'react';
import { Square } from '@droidex/icons';
import { CompactComposer } from '../composer/CompactComposer';
import { Button } from '../ui/Button';

/* The side chat's own small composer: a question, send, and stop while the
   side chat answers. A side question is short,
   so there are no attachments, skills, or modes here; the main composer has them. */

export function SideChatComposer({
  initialText = '',
  placeholder,
  live,
  blockedReason,
  leading,
  onSend,
  onStop,
}: {
  initialText?: string;
  placeholder: string;
  live: boolean;
  // Why nothing can be sent right now, shown in place of the send hint.
  blockedReason?: string;
  // The harness chip for a new side chat; follow-ups have none and fold to one line.
  leading?: ReactNode;
  // Returns whether the text was taken, so a refused send keeps the draft.
  onSend: (text: string) => boolean;
  onStop?: () => void;
}) {
  const [text, setText] = useState(initialText);
  const canSend = !live && !blockedReason && text.trim().length > 0;

  return (
    <div className="shrink-0 px-3 pb-3 pt-1">
      <CompactComposer
        value={text}
        onChange={setText}
        onSend={() => {
          if (canSend && onSend(text)) setText('');
        }}
        canSend={canSend}
        autoFocus
        placeholder={placeholder}
        label="Side chat message"
        sendLabel="Send side chat message"
        leading={leading}
        status={
          blockedReason ? (
            <span className="min-w-0 truncate text-caption text-muted">{blockedReason}</span>
          ) : null
        }
        action={
          live && onStop ? (
            <Button
              variant="primary"
              size="sm"
              shape="round"
              motion="opacity"
              onClick={onStop}
              aria-label="Stop side chat"
              title="Stop"
              icon={<Square className="size-icon-sm" fill="currentColor" strokeWidth={0} />}
            />
          ) : undefined
        }
      />
    </div>
  );
}
