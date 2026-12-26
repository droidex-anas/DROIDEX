import { useEffect, useId, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import { AlertTriangle } from '@droidex/icons';
import { firstLine } from '../../lib/firstLine';
import { stripAnsi } from '../../lib/tools';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';
import { useScrolling } from '../ui/useScrolling';
import { Caret, Expand, linkify } from './primitives';

// One anatomy for the transcript's tool and step rows
// (docs/design-system/components/TranscriptRow.md): a single `body` line that
// names what happened, a trailing column for counts and status, and a body that
// opens under the line, indented to the label column. Each part sets its own
// size and spacing, so a row passes only content and behaviour.

const LINE = 'flex min-w-0 items-center gap-1.5 text-body';

/** A row whose whole line opens and closes its body. */
export function RowToggle({
  open,
  onToggle,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={`group touch-target w-full text-left ${LINE}`}
    >
      {children}
    </button>
  );
}

/** A row whose whole line takes the reader somewhere else, such as to an agent's chat. */
export function RowButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={`group w-full text-left ${LINE}`}>
      {children}
    </button>
  );
}

/** The same line for a row with nothing to open, or with several controls of its own. */
export function RowLine({ children }: { children: ReactNode }) {
  return <div className={`group ${LINE}`}>{children}</div>;
}

/** What the row did; while the call runs it shimmers in its live form, and a
 *  call that did not happen says so in the muted tone. */
export function RowVerb({
  live = false,
  failed = false,
  className,
  children,
}: {
  live?: boolean;
  failed?: boolean;
  className?: string;
  children: ReactNode;
}) {
  let tone = 'text-secondary';
  if (failed) tone = 'text-muted';
  if (live) tone = 'shimmer-text font-medium';
  return <span className={cn('shrink-0', tone, className)}>{children}</span>;
}

/** The small glyph before the verb of a call that did not happen. A model
 *  retries its calls, so a failure is quiet: red is for destructive actions. */
export function FailedMark() {
  return <AlertTriangle aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />;
}

// A validation message leads each line with the path of the field it is
// about (`tasks.0.id: String must…`); the reader needs only the words.
const SCHEMA_PATH = /^[ \t]*[A-Za-z_$][\w$]*(?:\.[\w$]+|\[\d+\])*:[ \t]+(?=[A-Z])/gm;

/** What a failed call said, as words to read: no `Error:` lead, no schema paths. */
function failureWords(text: string): string {
  return stripAnsi(text)
    .trim()
    .replace(/^error:\s*/i, '')
    .replace(SCHEMA_PATH, '');
}

/** A failure's message on the ordinary tool panel. */
export function FailureMessage({ text }: { text: string }) {
  return (
    <ToolPanel>
      <p className="whitespace-pre-wrap break-words text-body text-secondary">
        {linkify(failureWords(text) || 'The call failed without saying why.')}
      </p>
    </ToolPanel>
  );
}

/** A call that did not happen: its first words on the row, the rest (or the
 *  fields it failed with, as `children`) behind the row's toggle. */
export function FailedRow({
  verb,
  message,
  children,
}: {
  verb: string;
  message: string;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const words = failureWords(message);
  const head = firstLine(words);
  // A narrow column cuts even a short reason off, so the row always opens onto all of it.
  const more = children ?? (words ? <FailureMessage text={message} /> : null);
  const line = (
    <>
      <FailedMark />
      <RowVerb failed>{verb}</RowVerb>
      {head && <RowObject title={head}>{head}</RowObject>}
    </>
  );
  if (!more) return <RowLine>{line}</RowLine>;
  return (
    <div>
      <RowToggle
        open={open}
        onToggle={() => {
          setOpen((o) => !o);
        }}
      >
        {line}
        <Caret open={open} />
      </RowToggle>
      <RowBody open={open} scroll>
        {more}
      </RowBody>
    </div>
  );
}

/** What the row acted on: a command, a query, a count. It truncates first. */
export function RowObject({
  title,
  className,
  children,
}: {
  title?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span title={title} className={cn('min-w-0 truncate text-muted', className)}>
      {children}
    </span>
  );
}

/** The trailing column: counts and a row-level status end on the row's right edge. */
export function RowEnd({ children }: { children: ReactNode }) {
  return <span className="ml-auto flex shrink-0 items-center gap-1.5">{children}</span>;
}

// Where a row's label starts: after an icon, or after an agent's avatar.
const BODY_INSET = { icon: 'mt-1.5 pl-5', avatar: 'mt-1.5 pl-6', flush: '' } as const;

// An opened tool detail first shows a 128px preview that does not scroll; more
// opens it to 224px, past which it scrolls inside itself.
const PREVIEW_PX = 128;

/** Every opened tool detail: a still preview that fades out when there is
 *  more, then, on "Show more" or a double-click, one 224px scroll region. */
export function ToolScroll({ active = true, children }: { active?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const regionId = useId();
  useScrolling(ref, active && expanded);
  // The content box reports its real height whatever the cap, including when
  // lazy detail or an image settles later.
  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const observer = new ResizeObserver(([entry]) => {
      const over = entry.contentRect.height > PREVIEW_PX;
      setOverflows(over);
      if (!over) setExpanded(false);
    });
    observer.observe(content);
    return () => {
      observer.disconnect();
    };
  }, []);
  const previewing = overflows && !expanded;
  return (
    <div>
      <div
        ref={ref}
        id={regionId}
        role="region"
        aria-label="Tool details"
        tabIndex={expanded ? 0 : undefined}
        onDoubleClick={() => {
          if (previewing) setExpanded(true);
        }}
        // Tabbing to a link under the fade opens the region, so focus never
        // lands on something the preview hides.
        onFocus={() => {
          if (previewing) setExpanded(true);
        }}
        className={cn(
          'rounded-lg',
          expanded ? 'max-h-56 overflow-y-auto overscroll-contain' : 'max-h-32 overflow-hidden',
          previewing && 'preview-fade',
        )}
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
          aria-controls={regionId}
          className="mt-0.5"
          onClick={() => {
            if (expanded) ref.current?.scrollTo({ top: 0 });
            setExpanded(!expanded);
          }}
        >
          {expanded ? 'Show less' : 'Show more'}
        </Button>
      )}
    </div>
  );
}

/** What a row opens onto, under its label column. */
export function RowBody({
  open,
  under = 'icon',
  scroll = false,
  children,
}: {
  open: boolean;
  under?: keyof typeof BODY_INSET;
  scroll?: boolean;
  children: ReactNode;
}) {
  return (
    <Expand open={open}>
      <div className={`${BODY_INSET[under]} phone:pl-3`}>
        {scroll ? <ToolScroll active={open}>{children}</ToolScroll> : children}
      </div>
    </Expand>
  );
}

const PANEL_TONE = {
  neutral: 'bg-elevated/50',
  quiet: 'bg-elevated/30',
  recessed: 'bg-bg/50',
} as const;

/** The tone-separated panel a row's output, answers or diff sit in. `flush`
 *  leaves the inset to content that pads itself, such as diff lines. */
export function ToolPanel({
  tone = 'neutral',
  flush = false,
  className,
  children,
}: {
  tone?: keyof typeof PANEL_TONE;
  flush?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg',
        PANEL_TONE[tone],
        !flush && 'px-3.5 py-2.5 phone:px-3',
        className,
      )}
    >
      {children}
    </div>
  );
}

// `text-code` also names the code fill colour, so the output always sets its own.
const OUTPUT_TONE = {
  strong: 'text-primary',
  muted: 'text-muted',
  faint: 'text-muted/80',
} as const;

/** Captured text, as the tool wrote it; the ToolScroll around it caps its height. */
export function ToolOutput({
  tone = 'muted',
  command = false,
  className,
  children,
  ...rest
}: {
  tone?: keyof typeof OUTPUT_TONE;
  /** A command asked to run: it wraps, so no part of it is off screen sideways, and scrolls past about six lines. */
  command?: boolean;
  className?: string;
  children: ReactNode;
} & Omit<HTMLAttributes<HTMLPreElement>, 'children' | 'className'>) {
  return (
    <pre
      {...rest}
      className={cn(
        'font-mono text-code whitespace-pre-wrap break-words',
        command && 'max-h-32 overflow-y-auto',
        OUTPUT_TONE[tone],
        className,
      )}
    >
      {children}
    </pre>
  );
}

/** A turn's own error event: quiet like a failed call, since the harness
 *  usually retries; the attempts it took say so. */
export function ErrorLine({ text, attempts }: { text: string; attempts?: number }) {
  return (
    <FailedRow
      verb={attempts ? `Failed after ${String(attempts)} attempts` : 'Failed'}
      message={text}
    />
  );
}
