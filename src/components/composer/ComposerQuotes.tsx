import { useLayoutEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Quote, X } from '@droidex/icons';
import type { ComposerDraftPastedText } from '../../features/composer-drafts/composerDrafts';
import { prefersReducedMotion, TRANSITION } from '../../lib/motion';
import { withVisualsNamed } from '../../lib/appBlocks';
import { closesFence, isTableDelimiter, openingFence } from '../../lib/markdownBlockScan';
import { QuoteProse } from '../QuoteProse';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';

const SHUT = { height: 0, opacity: 0 };

const isTableRow = (line: string) => line.trimStart().startsWith('|');

// A line clamp cannot cut into a code card or a table, so words stop before the
// first one, and a quote that opens with one shows its first two lines bare.
function QuotePreview({ text }: { text: string }) {
  const lines = withVisualsNamed(text).split('\n');
  const fence = openingFence(lines[0]);
  if (fence) {
    const closing = lines.findIndex((line, index) => index > 0 && closesFence(line, fence));
    return (
      <div className="overflow-hidden whitespace-pre font-mono text-code text-muted">
        {lines.slice(1, closing === -1 ? 3 : Math.min(closing, 3)).join('\n')}
      </div>
    );
  }
  if (isTableRow(lines[0])) {
    const rows = lines.filter((line) => !isTableDelimiter(line)).slice(0, 2);
    const cells = rows.map((row) => row.split(/(?<!\\)\|/).map((cell) => cell.trim()));
    return <QuoteProse text={cells.map((row) => row.filter(Boolean).join(' · ')).join('\\\n')} />;
  }
  const block = lines.findIndex((line) => openingFence(line) !== null || isTableRow(line));
  return <QuoteProse text={lines.slice(0, block === -1 ? undefined : block).join('\n')} />;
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
      className="no-scrollbar scroll-fade-y flex max-h-48 flex-col-reverse overflow-y-auto [--fade-to:to_top]"
    >
      <div>
        <AnimatePresence initial={false}>
          {quotes.map(({ id, text }) => (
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
    </div>
  );
}
