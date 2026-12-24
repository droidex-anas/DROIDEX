import { useLayoutEffect, useMemo, useRef } from 'react';
import { CircleCheckFilled, Copy } from '@droidex/icons';
import { formatFileSize } from '../../lib/fileSize';
import { lineCountLabel } from '../../lib/pastedText';
import { ViewerHeader } from '../files/ViewerHeader';
import { useCopiedFlash } from '../transcript/primitives';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';

/**
 * A long paste opened whole. In the composer it is edited here, every change
 * landing on the draft as it is typed; on a sent message it is read only.
 */
export function PastedTextDialog({
  text,
  onChange,
  onMoveToPrompt,
  onClose,
}: {
  text: string;
  onChange?: (text: string) => void;
  onMoveToPrompt?: () => void;
  onClose: () => void;
}) {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const { copied, copy } = useCopiedFlash();
  const size = useMemo(() => formatFileSize(new TextEncoder().encode(text).length), [text]);

  // A textarea starts with its caret after the last word, which would open a
  // long paste scrolled to its end.
  useLayoutEffect(() => {
    fieldRef.current?.setSelectionRange(0, 0);
  }, []);

  return (
    <Dialog onClose={onClose} size="expanded" initialFocusRef={fieldRef}>
      <ViewerHeader
        title="Pasted content"
        meta={`${size} · ${lineCountLabel(text)}`}
        onClose={onClose}
      >
        {onMoveToPrompt && (
          <Button variant="ghost" size="sm" onClick={onMoveToPrompt}>
            Move to prompt
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          icon={copied ? CircleCheckFilled : Copy}
          aria-label={copied ? 'Copied' : 'Copy pasted text'}
          onClick={() => {
            copy(text);
          }}
        />
      </ViewerHeader>
      <textarea
        ref={fieldRef}
        aria-label="Pasted text"
        value={text}
        readOnly={!onChange}
        spellCheck={false}
        onChange={(event) => onChange?.(event.target.value)}
        className="scrollbar-on-hover mt-4 min-h-0 w-full flex-1 resize-none rounded-lg bg-bg px-4 py-3 font-mono text-code text-secondary focus-visible:outline-none"
      />
    </Dialog>
  );
}
