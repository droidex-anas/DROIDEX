import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { ComposerHandle } from './ComposerEditor';

/** A chip removed by its own badge takes the focus with it; the draft picks it up. */
export function useFocusAfterChipRemoved(
  editorRef: RefObject<ComposerHandle | null>,
  draftKey: string,
  chipCount: number,
): void {
  const last = useRef({ draftKey, chipCount });
  useLayoutEffect(() => {
    const removed = last.current.draftKey === draftKey && chipCount < last.current.chipCount;
    last.current = { draftKey, chipCount };
    if (removed && document.activeElement === document.body) editorRef.current?.focus();
  }, [chipCount, draftKey, editorRef]);
}
