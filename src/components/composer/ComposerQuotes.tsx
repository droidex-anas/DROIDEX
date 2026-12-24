import { AnimatePresence, motion } from 'framer-motion';
import { Quote, X } from '@droidex/icons';
import type { ComposerDraftPastedText } from '../../features/composer-drafts/composerDrafts';
import { prefersReducedMotion, TRANSITION } from '../../lib/motion';
import { QuoteProse } from '../QuoteProse';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';

const SHUT = { height: 0, opacity: 0 };

// Quoted code shows its first two lines, without the block's frame and header.
function QuotePreview({ text }: { text: string }) {
  const code = /^(`{3,})[^\n]*\n([\s\S]*?)(?:\n\1|$)/.exec(text)?.[2];
  if (code === undefined) return <QuoteProse text={text} />;
  return (
    <div className="overflow-hidden whitespace-pre font-mono text-code text-muted">
      {code.split('\n').slice(0, 2).join('\n')}
    </div>
  );
}

/**
 * What the draft replies to, above its words: the first two lines of each quote.
 * A quote opens and closes its own height, so the chat above glides with it.
 */
export default function ComposerQuotes({
  pastedTexts,
  onRemove,
}: {
  pastedTexts: readonly ComposerDraftPastedText[];
  onRemove: (id: string) => void;
}) {
  return (
    <div className="no-scrollbar max-h-48 overflow-y-auto">
      <AnimatePresence initial={false}>
        {pastedTexts
          .filter((pasted) => pasted.quoted)
          .map(({ id, text }) => (
            <motion.div
              key={id}
              initial={SHUT}
              animate={{ height: 'auto', opacity: 1 }}
              exit={SHUT}
              transition={prefersReducedMotion() ? { duration: 0 } : TRANSITION.move}
              className="overflow-hidden"
            >
              <div className="mx-1.5 mt-1.5 flex items-start gap-2 rounded-md bg-text/5 py-1 pl-2.5 pr-1">
                <Quote aria-hidden="true" className="mt-1.5 size-icon-sm shrink-0 text-muted" />
                <div inert className="my-1 line-clamp-2 min-w-0 flex-1">
                  <QuotePreview text={text} />
                </div>
                <Tooltip label="Remove quote">
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={X}
                    aria-label="Remove quote"
                    onClick={() => {
                      onRemove(id);
                    }}
                  />
                </Tooltip>
              </div>
            </motion.div>
          ))}
      </AnimatePresence>
    </div>
  );
}
