import { useDeferredValue, useMemo, useRef, useState } from 'react';
import { cn } from '../ui/cn';
import { Popover } from '../ui/Popover';
import { Tooltip } from '../ui/Tooltip';
import { extractMarkdownHeadings } from '../../lib/markdownHeadings';
import { HeadingList } from './HeadingList';

const MAX_MARKS = 8;
const MARK = { 1: 'w-4', 2: 'w-3 opacity-75', 3: 'w-2 opacity-50' };

/** A document's headings as marks in its margin, which open the list to jump by. */
export function DocOutline({ text, onGoTo }: { text: string; onGoTo: (line: number) => void }) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const deferred = useDeferredValue(text);
  const headings = useMemo(() => extractMarkdownHeadings(deferred), [deferred]);
  if (headings.length === 0) return null;
  return (
    <>
      <Tooltip label="Document outline" placement="right" disabled={open}>
        <button
          ref={anchorRef}
          type="button"
          aria-label="Document outline"
          aria-expanded={open}
          onClick={() => {
            setOpen((shown) => !shown);
          }}
          className="flex cursor-pointer flex-col items-start gap-1.5 rounded-md p-2 text-muted transition-colors duration-quick ease-smooth-out hover:bg-surface hover:text-primary"
        >
          {headings.slice(0, MAX_MARKS).map(({ line, level }) => (
            <span
              key={line}
              className={cn('block h-0.5 rounded-full bg-current', MARK[level])}
              aria-hidden="true"
            />
          ))}
        </button>
      </Tooltip>
      <Popover
        open={open}
        anchorRef={anchorRef}
        label="Document outline"
        placement="right-start"
        width={240}
        onClose={() => {
          setOpen(false);
        }}
        className="p-1.5"
      >
        <HeadingList
          headings={headings}
          onSelect={({ line }) => {
            onGoTo(line);
            setOpen(false);
          }}
        />
      </Popover>
    </>
  );
}
