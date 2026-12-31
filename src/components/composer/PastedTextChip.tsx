import { lazy, startTransition, Suspense, useMemo, useState } from 'react';
import { lineCount, lineCountLabel, pastedTextSize } from '../../lib/pastedText';
import { firstLine } from '../../lib/firstLine';
import { ChipRemoveButton } from './ChipRemoveButton';
import { CHIP_SURFACE } from './chipSurface';
import { named } from '../../lib/lazyNamed';

const PastedTextDialog = lazy(named(() => import('./PastedTextDialog'), 'PastedTextDialog'));

/**
 * A long paste as one quiet card: how it starts and how much there is.
 * Clicking it opens the whole text, which the composer can also edit there.
 */
export function PastedTextChip({
  text,
  onChange,
  onMoveToPrompt,
  onOpen,
  onRemove,
}: {
  text: string;
  onChange?: (text: string) => void;
  onMoveToPrompt?: () => void;
  /** Opens it somewhere of your own instead of its dialog. */
  onOpen?: () => void;
  onRemove?: () => void;
}) {
  const [open, setOpen] = useState(false);
  // A paste can be megabytes, and the composer draws its chips on every key.
  const { opening, amount } = useMemo(
    () => ({
      opening: firstLine(text),
      // One endless line, such as minified code, is measured by its size.
      amount: lineCount(text) === 1 ? pastedTextSize(text) : lineCountLabel(text),
    }),
    [text],
  );
  return (
    <>
      <span className="group/chip relative block w-60 max-w-full shrink-0">
        <button
          type="button"
          aria-label={`Open pasted text: ${opening}`}
          onClick={() => {
            if (onOpen) {
              onOpen();
              return;
            }
            startTransition(() => {
              setOpen(true);
            });
          }}
          className={`block w-full rounded-xl px-3 py-2.5 text-left ${CHIP_SURFACE}`}
        >
          <span className="block truncate text-body text-primary">{opening}</span>
          <span className="mt-0.5 block text-caption tabular-nums text-muted">
            Pasted · {amount}
          </span>
        </button>
        {onRemove && <ChipRemoveButton title="Remove pasted text" onRemove={onRemove} />}
      </span>
      <Suspense fallback={null}>
        {open && (
          <PastedTextDialog
            text={text}
            onChange={onChange}
            onMoveToPrompt={onMoveToPrompt}
            onClose={() => {
              setOpen(false);
              // Emptied out, there is nothing left to send.
              if (text.trim() === '') onRemove?.();
            }}
          />
        )}
      </Suspense>
    </>
  );
}
