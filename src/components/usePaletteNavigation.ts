import { useEffect, useRef, useState } from 'react';

// Shared arrow-key navigation for the palettes: selection wraps around, resets whenever
// the query changes, stays on a row when the list shrinks, Enter activates the
// selected entry, Escape closes. A row selected from the keyboard is kept in
// view as rows load or resize, until the pointer hovers a row or the wheel
// scrolls the list.
// Rows should select on mouse move, not mouseenter, which fires as rows scroll
// under a resting pointer and would take the keyboard selection back.
// Once moved, the selection stays on its entry while late results change what
// stands above it, so Enter never runs something else. Until then it stays on
// the first row, the best match.
export function usePaletteNavigation<Entry>({
  query,
  entries,
  keyOf,
  onEnter,
  onClose,
}: {
  query: string;
  entries: Entry[];
  keyOf: (entry: Entry) => string;
  onEnter: (entry: Entry) => void;
  onClose: () => void;
}): {
  selected: number;
  selectedRowRef: React.RefObject<HTMLButtonElement | null>;
  setSelected: (index: number) => void;
  handleKeyDown: (e: React.KeyboardEvent) => void;
  handleWheel: (e: React.WheelEvent) => void;
} {
  const [selection, setSelection] = useState<{
    query: string;
    index: number;
    key: string | null;
    fromKeyboard: boolean;
  }>({ query, index: 0, key: null, fromKeyboard: true });
  const selectedRowRef = useRef<HTMLButtonElement>(null);

  const keyAt = (index: number) => {
    const entry = entries.at(index);
    return entry === undefined ? null : keyOf(entry);
  };
  const kept =
    selection.key === null ? -1 : entries.findIndex((entry) => keyOf(entry) === selection.key);
  const lastIndex = Math.max(entries.length - 1, 0);
  const selected = kept >= 0 ? kept : Math.min(selection.index, lastIndex);
  if (selection.query !== query) {
    setSelection({ query, index: 0, key: null, fromKeyboard: true });
  } else if (selected !== selection.index || (selection.key !== null && kept < 0)) {
    // Its entry moved, or left and the row now in its place takes over.
    setSelection({
      ...selection,
      index: selected,
      key: selection.key === null ? null : keyAt(selected),
    });
  }
  const { fromKeyboard } = selection;

  useEffect(() => {
    if (fromKeyboard) selectedRowRef.current?.scrollIntoView({ block: 'nearest' });
  }, [fromKeyboard, selected, entries]);

  const select = (index: number, byKeyboard: boolean) => {
    setSelection({ query, index, key: keyAt(index), fromKeyboard: byKeyboard });
  };

  const setSelected = (index: number) => {
    if (index !== selected || fromKeyboard) select(index, false);
  };

  const handleWheel = (e: React.WheelEvent) => {
    const scrollsList = e.deltaY !== 0 && !e.ctrlKey;
    if (fromKeyboard && scrollsList) setSelection({ ...selection, fromKeyboard: false });
  };

  const moveSelection = (step: number) => {
    if (entries.length === 0) return;
    select((selected + step + entries.length) % entries.length, true);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveSelection(1);
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveSelection(-1);
    }
    if (e.key === 'Enter') {
      const entry = entries.at(selected);
      if (!entry) return;
      // Activation can close the palette and restore focus to its opener.
      e.preventDefault();
      onEnter(entry);
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  return { selected, selectedRowRef, setSelected, handleKeyDown, handleWheel };
}
