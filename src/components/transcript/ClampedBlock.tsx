import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp } from '@droidex/icons';
import { Button } from '../ui/Button';

function ExpandButton({
  expanded,
  controls,
  onClick,
}: {
  expanded: boolean;
  controls: string;
  onClick: () => void;
}) {
  return (
    <Button
      size="sm"
      shape="round"
      icon={expanded ? ChevronUp : ChevronDown}
      onClick={onClick}
      aria-expanded={expanded}
      aria-controls={controls}
      className="touch-target"
    >
      {expanded ? 'Show less' : 'Show more'}
    </Button>
  );
}

/* Caps long content at whole rendered lines, so the cut never slices through
   one, and only when there is a meaningful amount to hide. Lines are the
   surrounding type style's own line box (`lh`), so the cap follows the UI size.
   `fade` is the gradient that melts the last lines into the surface behind
   them. */
export function ClampedBlock({
  lines,
  fade,
  contentClassName = 'flow-root',
  children,
}: {
  lines: number;
  fade: string;
  contentClassName?: string;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [contentLines, setContentLines] = useState<number | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const capId = useId();

  // The cap lives on the outer box, so the inner box always reports the real
  // content height, including when an image or code card settles later. The
  // observer hands over a height the browser has already laid out, so a
  // transcript mounting many blocks never forces a synchronous layout for
  // each one, and the line box is a style value rather than a measurement.
  // `flow-root` keeps the last child's margin inside that height, and the count
  // rounds up: a reading even a pixel short would slice the final line once
  // expanded.
  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const observer = new ResizeObserver(([entry]) => {
      const lineHeight = parseFloat(getComputedStyle(content).lineHeight);
      if (lineHeight > 0) setContentLines(Math.ceil(entry.contentRect.height / lineHeight));
    });
    observer.observe(content);
    return () => {
      observer.disconnect();
    };
  }, []);

  // Capped until measured, so long content is short from its first paint
  // instead of drawn at full height and then collapsed. Once measured, one line
  // of slack: content that only just overflows shows in full rather than
  // hiding a single line behind a control.
  const clamped = contentLines !== null && contentLines > lines + 1;
  let maxLines: number | undefined;
  if (contentLines === null) maxLines = lines;
  else if (clamped) maxLines = expanded ? contentLines : lines;

  return (
    <div className="relative w-full min-w-0">
      <div
        id={capId}
        className="overflow-hidden duration-300 ease-out motion-reduce:transition-none"
        style={{
          transitionProperty: 'max-height',
          ...(maxLines === undefined ? {} : { maxHeight: `${String(maxLines)}lh` }),
        }}
      >
        <div ref={contentRef} className={contentClassName}>
          {children}
        </div>
      </div>
      {clamped && !expanded && (
        <div
          className={`pointer-events-none absolute inset-x-0 bottom-0 flex h-16 items-end justify-center bg-gradient-to-t to-transparent ${fade}`}
        >
          <div className="pointer-events-auto">
            <ExpandButton
              expanded={false}
              controls={capId}
              onClick={() => {
                setExpanded(true);
              }}
            />
          </div>
        </div>
      )}
      {clamped && expanded && (
        <div className="mt-2 flex justify-center">
          <ExpandButton
            expanded
            controls={capId}
            onClick={() => {
              setExpanded(false);
            }}
          />
        </div>
      )}
    </div>
  );
}
