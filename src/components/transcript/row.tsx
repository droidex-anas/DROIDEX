import { useState, type ReactNode } from 'react';
import { stripAnsi } from '../../lib/tools';
import { cn } from '../ui/cn';
import { Caret, ErrorTag, Expand, firstLine, linkify } from './primitives';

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
      className={`group w-full text-left ${LINE}`}
    >
      {children}
    </button>
  );
}

/** The same line for a row with nothing to open, or with several controls of its own. */
export function RowLine({ children }: { children: ReactNode }) {
  return <div className={`group ${LINE}`}>{children}</div>;
}

/** What the row did; while the call runs it shimmers in its live form. */
export function RowVerb({
  live = false,
  className,
  children,
}: {
  live?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn('shrink-0', live ? 'shimmer-text font-medium' : 'text-secondary', className)}
    >
      {children}
    </span>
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

/** What a row opens onto, under its label column. */
export function RowBody({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <Expand open={open}>
      <div className="mt-1.5 pl-5">{children}</div>
    </Expand>
  );
}

const PANEL_TONE = {
  neutral: 'bg-elevated/50',
  quiet: 'bg-elevated/30',
  recessed: 'bg-bg/50',
  danger: 'bg-danger-soft',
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
        !flush && 'px-3.5 py-2.5',
        className,
      )}
    >
      {children}
    </div>
  );
}

// `text-code` also names the code fill colour, so the output always sets its own.
const OUTPUT_TONE = {
  muted: 'text-muted',
  faint: 'text-muted/80',
  danger: 'text-danger',
} as const;

/** Captured text, as the tool wrote it; long output scrolls inside the panel. */
export function ToolOutput({
  tone = 'muted',
  className,
  children,
}: {
  tone?: keyof typeof OUTPUT_TONE;
  className?: string;
  children: ReactNode;
}) {
  return (
    <pre
      className={cn(
        'max-h-56 overflow-auto whitespace-pre-wrap break-words font-mono text-code',
        OUTPUT_TONE[tone],
        className,
      )}
    >
      {children}
    </pre>
  );
}

// A standalone failed result (or a pure error event) rendered as a collapsible
// row: a red "error" tag with the first line, expanding to the full message,
// or to `children` when the failure came as fields. An error reads like the
// other turn rows ("Worked for 12s"): a disclosure whose label names the error,
// with the tag at the row's right edge.
export function ErrorLine({
  text,
  attempts,
  children,
}: {
  text: string;
  attempts?: number;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const body = stripAnsi(text).trim();
  const head = firstLine(body);
  const label = /^error\b/i.test(head) ? head : `Error: ${head}`;
  return (
    <div>
      <RowToggle
        open={open}
        onToggle={() => {
          setOpen((o) => !o);
        }}
      >
        <span className="min-w-0 truncate text-secondary">{label}</span>
        {attempts ? <span className="shrink-0 text-muted">· {attempts} attempts</span> : null}
        <Caret open={open} />
        <RowEnd>
          <ErrorTag />
        </RowEnd>
      </RowToggle>
      <RowBody open={open}>
        <ToolPanel tone="danger" className="text-body">
          {children ?? <ToolOutput tone="danger">{linkify(body)}</ToolOutput>}
        </ToolPanel>
      </RowBody>
    </div>
  );
}
