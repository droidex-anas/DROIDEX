import { useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Quote, X } from '@droidex/icons';
import type { ComposerDraftPastedText } from '../../features/composer-drafts/composerDrafts';
import { prefersReducedMotion, TRANSITION } from '../../lib/motion';
import { quoteWords } from '../../lib/quoteWords';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';
import QuoteReply from './QuoteReply';

const SHUT = { height: 0, opacity: 0 };

function QuoteChip({
  quote,
  onReply,
  onRemove,
}: {
  quote: ComposerDraftPastedText;
  onReply: (reply: string) => void;
  onRemove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const chipRef = useRef<HTMLButtonElement>(null);
  return (
    <div className="mx-1.5 mt-1.5 flex items-center rounded-md bg-text/5">
      <button
        ref={chipRef}
        type="button"
        title={quote.reply}
        aria-haspopup="dialog"
        aria-expanded={editing}
        onClick={() => {
          setEditing((open) => !open);
        }}
        className="flex h-control-sm min-w-0 flex-1 items-center gap-2 rounded-md pl-2.5 text-left text-body transition-colors duration-150 ease-out hover:text-primary"
      >
        <Quote aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />
        <span className="min-w-0 truncate text-secondary">{quoteWords(quote.text)}</span>
        {quote.reply && <span className="shrink-0 text-caption text-muted">With reply</span>}
      </button>
      <Tooltip label="Remove quote">
        <Button variant="ghost" size="sm" icon={X} aria-label="Remove quote" onClick={onRemove} />
      </Tooltip>
      <QuoteReply
        open={editing}
        onClose={() => {
          setEditing(false);
        }}
        anchorRef={chipRef}
        placement="top-start"
        quote={quote.text}
        reply={quote.reply}
        onDone={(reply) => {
          onReply(reply);
          setEditing(false);
        }}
      />
    </div>
  );
}

/**
 * What the draft replies to, one line each over its words; pressing one opens its reply.
 * A chip opens and closes its own height, so the chat above glides with it.
 */
export default function ComposerQuotes({
  pastedTexts,
  onReply,
  onRemove,
}: {
  pastedTexts: readonly ComposerDraftPastedText[];
  onReply: (id: string, reply: string) => void;
  onRemove: (id: string) => void;
}) {
  const quotes = pastedTexts.filter((pasted) => pasted.quoted);
  const listRef = useRef<HTMLDivElement>(null);
  const newest = quotes.at(-1)?.id;
  useLayoutEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
  }, [newest]);
  return (
    // Reversed, the list rests at its end, so a quote just added is the one in view.
    <div
      ref={listRef}
      className="no-scrollbar scroll-fade-y flex max-h-40 flex-col-reverse overflow-y-auto [--fade-to:to_top]"
    >
      <div>
        <AnimatePresence initial={false}>
          {quotes.map((quote) => (
            <motion.div
              key={quote.id}
              initial={SHUT}
              animate={{ height: 'auto', opacity: 1 }}
              exit={SHUT}
              transition={prefersReducedMotion() ? { duration: 0 } : TRANSITION.move}
              className="overflow-hidden"
            >
              <QuoteChip
                quote={quote}
                onReply={(reply) => {
                  onReply(quote.id, reply);
                }}
                onRemove={() => {
                  onRemove(quote.id);
                }}
              />
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}
