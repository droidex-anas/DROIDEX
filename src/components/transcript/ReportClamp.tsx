import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';

// Five prose line boxes: about four lines of text once a paragraph gap takes one.
const PREVIEW_LINES = 5;

// Reports the reader opened stay open when the virtualized feed remounts them,
// so scrolling back up never snaps one shut and shifts the rows below.
const opened = new Set<string>();

/**
 * A report the agent wrote mid-turn, kept out of the turn's fold: its first
 * lines melt into the background (`preview-fade`) above a quiet Show more that
 * opens it in place. It folds in whole prose lines (`lh`), capped from its
 * first paint, and one line of slack lets a report that only just overflows
 * show in full, with no fade and no button.
 */
export function ReportClamp({ id, children }: { id: string; children: ReactNode }) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(() => opened.has(id));
  const [overflows, setOverflows] = useState<boolean | null>(null);
  const previewId = useId();
  // Measured before the first paint: a Show more that arrives a frame later
  // makes the row taller than the place the feed just gave it.
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const measure = (height: number) => {
      const lineHeight = parseFloat(getComputedStyle(content).lineHeight);
      if (lineHeight > 0) setOverflows(Math.ceil(height / lineHeight) > PREVIEW_LINES + 1);
    };
    measure(content.offsetHeight);
    const observer = new ResizeObserver(([entry]) => {
      measure(entry.contentRect.height);
    });
    observer.observe(content);
    return () => {
      observer.disconnect();
    };
  }, []);
  const toggle = (open: boolean) => {
    if (open) opened.add(id);
    else opened.delete(id);
    setExpanded(open);
  };
  const capped = !expanded && overflows !== false;
  return (
    <div className="text-prose">
      <div
        id={previewId}
        // Tabbing to a link under the fade opens the report, so focus never
        // lands on something the preview hides.
        onFocus={() => {
          if (capped) toggle(true);
        }}
        className={cn(capped && 'overflow-hidden', capped && overflows && 'preview-fade')}
        style={capped ? { maxHeight: `${String(PREVIEW_LINES)}lh` } : undefined}
      >
        <div ref={contentRef} className="flow-root">
          {children}
        </div>
      </div>
      {overflows && (
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          aria-controls={previewId}
          className="-ml-1.5 mt-0.5"
          onClick={() => {
            toggle(!expanded);
          }}
        >
          {expanded ? 'Show less' : 'Show more'}
        </Button>
      )}
    </div>
  );
}
