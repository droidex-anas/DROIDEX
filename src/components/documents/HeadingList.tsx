import { cn } from '../ui/cn';
import { ITEM_HIGHLIGHT, ITEM_ROW } from '../ui/Menu';
import type { MarkdownHeadingItem } from './docPreferences';

const INDENT = { 1: '', 2: 'pl-4', 3: 'pl-6' };

/** The headings of an outline popover, to jump by. */
export function HeadingList({
  headings,
  onSelect,
}: {
  headings: readonly MarkdownHeadingItem[];
  onSelect: (heading: MarkdownHeadingItem) => void;
}) {
  return (
    <div className="-mr-1.5 max-h-72 overflow-y-auto">
      {headings.map((heading) => (
        <button
          key={heading.line}
          type="button"
          onClick={() => {
            onSelect(heading);
          }}
          className={cn(
            ITEM_ROW,
            ITEM_HIGHLIGHT.pointer,
            'cursor-pointer text-primary',
            INDENT[heading.level],
          )}
        >
          <span className="min-w-0 truncate">{heading.text}</span>
        </button>
      ))}
    </div>
  );
}
