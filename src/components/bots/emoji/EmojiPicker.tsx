import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Clock } from '@droidex/icons';
import { Picker, usePicker } from '../../ui/Picker';
import { cn } from '../../ui/cn';
import {
  EMOJI_GROUPS,
  findEmoji,
  gridRows,
  gridStep,
  rememberEmoji,
  suggestedEmoji,
} from './emoji';
import { EMOJI_PICKER_SIZE } from './pickerSize';

const NAME_HEIGHT = 32;
/** `control-lg`, the height of a cell. */
const ROW_HEIGHT = 36;

/** Stands for its group in the strip under the search. */
const GROUP_MARKS = ['😀', '👋', '🐻', '🍔', '✈️', '⚽', '💡', '💜', '🏁'];

/** Any emoji at all: search it, jump to a group, or walk the grid with the arrows. */
export default function EmojiPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const [query, setQuery] = useState('');
  const [suggested] = useState(suggestedEmoji);
  const list = useRef<HTMLDivElement>(null);

  const searching = query.trim() !== '';
  const shown = useMemo(
    () =>
      searching
        ? [{ name: 'Found', emoji: findEmoji(query) }]
        : [{ name: 'Suggested', emoji: suggested }, ...EMOJI_GROUPS],
    [searching, query, suggested],
  );
  const rows = useMemo(() => gridRows(shown), [shown]);
  const every = useMemo(() => shown.flatMap(({ emoji }) => emoji), [shown]);
  const picker = usePicker(every.length, 0);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => list.current,
    estimateSize: (index) => (rows[index].kind === 'name' ? NAME_HEIGHT : ROW_HEIGHT),
    overscan: 3,
    initialRect: EMOJI_PICKER_SIZE,
  });

  const pick = (emoji: string) => {
    rememberEmoji(emoji);
    onPick(emoji);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const place = gridStep(rows, picker.active, event.key);
    if (place === null) return;
    event.preventDefault();
    picker.move(place);
    virtualizer.scrollToIndex(
      rows.findLastIndex((row) => row.kind === 'emoji' && row.first <= place),
    );
  };

  const names = rows.flatMap((row, index) => (row.kind === 'name' ? index : []));
  const top = virtualizer.scrollOffset ?? 0;
  const group = names.findLastIndex(
    (index) => (virtualizer.getOffsetForIndex(index, 'start')?.[0] ?? 0) <= top + 1,
  );

  return (
    <Picker
      state={picker}
      onEnter={(index) => {
        pick(every[index].emoji);
      }}
    >
      <div className="flex flex-col" style={EMOJI_PICKER_SIZE}>
        <Picker.Search
          value={query}
          placeholder="Search emoji"
          aria-label="Search emoji"
          onChange={(event) => {
            setQuery(event.target.value);
            virtualizer.scrollToOffset(0);
          }}
          onKeyDown={onKeyDown}
        />
        {!searching && (
          <div className="flex shrink-0 justify-between px-2 pt-2">
            {names.map((index, at) => (
              <button
                key={index}
                type="button"
                tabIndex={-1}
                aria-label={shown[at].name}
                aria-pressed={at === group}
                onMouseDown={(event) => {
                  event.preventDefault();
                }}
                onClick={() => {
                  virtualizer.scrollToIndex(index, { align: 'start' });
                }}
                className={cn(
                  'flex size-control-sm items-center justify-center rounded-md text-body transition duration-quick ease-out',
                  at === group
                    ? 'bg-elevated dark:bg-active'
                    : 'opacity-60 grayscale hover:opacity-100',
                )}
              >
                {at === 0 ? <Clock className="size-icon-md text-secondary" /> : GROUP_MARKS[at - 1]}
              </button>
            ))}
          </div>
        )}
        <Picker.List ref={list} label="Emoji" tabIndex={-1} className="overscroll-contain">
          {every.length === 0 && (
            <p className="px-2 py-8 text-center text-caption text-muted">No emoji for that.</p>
          )}
          <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
            {every.length > 0 &&
              virtualizer.getVirtualItems().map(({ index, start }) => {
                const row = rows[index];
                return (
                  <div
                    key={index}
                    role="presentation"
                    className="absolute inset-x-0 top-0"
                    style={{ transform: `translateY(${String(start)}px)` }}
                  >
                    {row.kind === 'name' ? (
                      <p className="px-2 pb-1 pt-2.5 text-label text-muted">{row.name}</p>
                    ) : (
                      <div role="presentation" className="grid grid-cols-8">
                        {row.emoji.map(({ emoji, name }, column) => (
                          <Picker.Option
                            key={emoji}
                            cell
                            index={row.first + column}
                            aria-label={name}
                            onSelect={() => {
                              pick(emoji);
                            }}
                          >
                            {emoji}
                          </Picker.Option>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        </Picker.List>
      </div>
    </Picker>
  );
}
