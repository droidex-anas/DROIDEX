import { useContext, useEffect, useMemo, useState } from 'react';
import { ChevronRight } from '@droidex/icons';
import type { TranscriptEvent } from '@droidex/protocol';
import type { ToolActivityDensity } from '../../lib/toolActivity';
import {
  MAX_DIFF_CARDS_PER_COMMIT,
  createDiffDisclosure,
  mountNextRevealedDiffCards,
  reopenDiffDisclosure,
  revealNextDiffCards,
  type FileChange,
} from '../../lib/diff';
import { compactPath } from '../../lib/pathDisplay';
import type { OpenReviewFileHandler } from '../../lib/reviewFocus';
import { formatDuration } from '../../lib/tools';
import type { FeedChange, FeedItem } from '../chatFeed';
import { DiffCard } from '../DiffView';
import { MessageBubble } from './messageBubble';
import { Caret, Expand, useElapsed } from './primitives';
import { RowBody, RowEnd, RowToggle } from './row';
import { ChangeCount } from './ChangeCount';
import { Button } from '../ui/Button';
import { hasPendingCall, renderToolEvents, summarizeTools } from './rows';
import { ImageFold, toolEventImages } from './toolImages';

/* ── One run of tool calls at the configured density. Compact folds the run to
   a single aggregate line ("Explored 4 files, 1 search") that expands to the
   per-tool lines; balanced shows one line per tool, each expanding to its body;
   detailed renders the bodies inline. ── */
export function ToolGroupItem({
  events,
  active = false,
  sessionLive = active,
  density = 'balanced',
  onOpenReviewFile,
}: {
  events: TranscriptEvent[];
  active?: boolean;
  // A call without its result is in flight while the session runs, even once
  // a later item (prose, thinking) has become the tail and `active` is off.
  sessionLive?: boolean;
  density?: ToolActivityDensity;
  onOpenReviewFile?: OpenReviewFileHandler;
}) {
  const [open, setOpen] = useState(false);
  // The header shimmers and speaks progressively while a call is in flight,
  // even once later prose has taken the tail from this group.
  const inFlight = useMemo(() => hasPendingCall(events, sessionLive), [events, sessionLive]);
  const summary = useMemo(
    () => (density === 'compact' ? summarizeTools(events, inFlight) : null),
    [density, events, inFlight],
  );
  const images = useMemo(() => (summary ? toolEventImages(events) : []), [summary, events]);
  // While the group is live each new row enters with motion (see index.css);
  // a settled group is history and renders still.
  const rows = `space-y-2.5${active ? ' tool-rows-live' : ''}`;
  if (!summary) {
    return (
      <div className={rows}>
        {renderToolEvents(events, sessionLive, density === 'detailed', onOpenReviewFile)}
      </div>
    );
  }
  return (
    <div>
      <RowToggle
        open={open}
        onToggle={() => {
          setOpen((o) => !o);
        }}
      >
        <summary.icon className="size-icon-sm shrink-0 text-muted" />
        {inFlight ? (
          <span className="shimmer-text text-body-strong">{summary.label}</span>
        ) : (
          <span className="text-muted group-hover:text-secondary transition-colors">
            {summary.label}
          </span>
        )}
        <Caret open={open} />
      </RowToggle>
      <ImageFold images={images}>
        <RowBody open={open}>
          <div className={rows}>
            {renderToolEvents(events, sessionLive, false, onOpenReviewFile)}
          </div>
        </RowBody>
      </ImageFold>
    </div>
  );
}

/* ── Worked-for group: a completed turn's steps folded into one disclosure.
   Pure shell — the parent renders each child feed item so this module does not
   depend on the row dispatcher. The header stays a bare "Worked for 12s"; the
   turn's detail belongs inside the fold, rendered at the configured density.
   The running turn's fold counts up as "Working 12s" and is the turn's one
   live cue. ── */
export function WorkedGroup({
  item,
  children,
}: {
  item: Extract<FeedItem, { type: 'worked' }>;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // The fold shows the pictures inside it as one strip under its header, open
  // or closed: they are what the agent looked at, not detail.
  const images = useMemo(
    () =>
      toolEventImages(item.items.flatMap((child) => (child.type === 'tools' ? child.events : []))),
    [item.items],
  );
  // Where a chat reads as messages, the step it is on is its side's words until it writes some.
  const Bubble = useContext(MessageBubble);
  const speaks = Bubble && item.step && !item.isAbove;
  const toggle = (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => {
        setOpen((o) => !o);
      }}
      className={`touch-target flex ${speaks ? 'text-prose' : `h-control-sm ${Bubble ? 'text-body' : 'text-body-lg'}`} min-w-0 max-w-full items-center gap-1 text-left text-quiet transition-colors duration-150 hover:text-secondary focus-visible:text-secondary`}
    >
      {item.runningSince != null ? (
        <WorkingLabel startTs={item.runningSince} step={item.step} />
      ) : item.label ? (
        <span className="shrink-0">{item.label}</span>
      ) : (
        <span className="shrink-0">
          Worked
          {item.durationMs >= 1000 && (
            <span className="tabular-nums"> for {formatDuration(item.durationMs)}</span>
          )}
        </span>
      )}
      {/* Unlike row carets, always shown: it is the only cue that the turn's steps are folded here. */}
      <ChevronRight
        aria-hidden="true"
        className={`size-icon-sm shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none ${
          open ? 'rotate-90' : ''
        }`}
      />
    </button>
  );
  // eslint-disable-next-line design-policy/design-tokens -- rules.md lines that carry meaning: marks where the turn's work ends and its answer begins
  const edge = `border-b pb-1.5 ${item.runningSince != null ? 'border-transparent' : 'border-divider'}`;
  let header = toggle;
  if (speaks) header = <Bubble from="bot">{toggle}</Bubble>;
  else if (Bubble) header = <div className="flex h-4 items-center pl-3.5">{toggle}</div>;
  return (
    <div className={Bubble ? undefined : edge}>
      {header}
      <ImageFold images={images}>
        <Expand open={open}>
          <div className="mt-3 space-y-2.5 pb-1.5 pl-5 phone:pl-3">{children}</div>
        </Expand>
      </ImageFold>
    </div>
  );
}

// "Working 12s", or the step the turn is on: "Running a command 12s". A
// screen reader is told Working and nothing more: the step would otherwise be
// read out again each time it changes.
function WorkingLabel({ startTs, step = 'Working' }: { startTs: number; step?: string }) {
  const elapsed = useElapsed(startTs, true);
  const time = elapsed >= 1000 ? ` ${formatDuration(elapsed)}` : '';
  return (
    <span className="shimmer-text flex min-w-0 tabular-nums">
      <span aria-live="polite" className="sr-only">
        Working
      </span>
      <span aria-hidden="true" className="truncate">
        {step}
      </span>
      <span aria-hidden="true" className="shrink-0 whitespace-pre">
        {time}
      </span>
    </span>
  );
}

// "Created src/lib/tools.ts", "Edited 3 files · 5 edits": one file names its
// path, so a new file always says where it went.
function diffGroupLabel(changes: FeedChange[], fileCount: number, writing: boolean): string {
  const created = changes.every((c) => c.change.verb === 'create');
  const [done, live] = created ? ['Created', 'Creating'] : ['Edited', 'Editing'];
  const verb = writing ? live : done;
  const edits = `${String(changes.length)} ${changes.length === 1 ? 'edit' : 'edits'}`;
  if (fileCount > 1) return `${verb} ${String(fileCount)} files · ${edits}`;
  const path = compactPath(changes[0].change.path);
  return changes.length > 1 ? `${verb} ${path} · ${edits}` : `${verb} ${path}`;
}

/* ── Folded run of file edits: one collapsible header over individual diffs.
   `inlineDiffs` (the "Show inline code diffs" setting) is the default open
   state; a manual toggle wins over the setting for that row. ── */
export function DiffGroup({
  changes,
  cwd,
  onOpenDiff,
  onOpenReviewFile,
  inlineDiffs = true,
  live = false,
}: {
  changes: FeedChange[];
  cwd?: string;
  onOpenDiff?: (c: FileChange) => void;
  onOpenReviewFile?: OpenReviewFileHandler;
  inlineDiffs?: boolean;
  // The turn is still streaming: edits without a result are being written.
  live?: boolean;
}) {
  const [override, setOverride] = useState<boolean | null>(null);
  const open = override ?? inlineDiffs;
  const [disclosure, setDisclosure] = useState(() => createDiffDisclosure(changes.length));
  const added = changes.reduce((s, c) => s + c.change.added, 0);
  const removed = changes.reduce((s, c) => s + c.change.removed, 0);
  const files = new Set(changes.map((c) => c.change.path));
  const writing = live && changes.some((c) => c.pending);
  const label = diffGroupLabel(changes, files.size, writing);
  // Mount bounded chunks so neither opening nor disclosing a genuinely huge
  // edit run creates one long renderer commit. No diff content is discarded.
  const shown = changes.slice(0, disclosure.mountedCount);
  const hiddenCount = changes.length - shown.length;
  const revealCount = Math.min(MAX_DIFF_CARDS_PER_COMMIT, hiddenCount);
  const canRevealMore = hiddenCount > 0 && disclosure.mountedCount >= disclosure.revealedCount;

  useEffect(() => {
    if (!open || disclosure.mountedCount >= disclosure.revealedCount) return;
    const frame = requestAnimationFrame(() => {
      setDisclosure((current) => mountNextRevealedDiffCards(current, changes.length));
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [changes.length, disclosure.mountedCount, disclosure.revealedCount, open]);

  return (
    <div>
      <RowToggle
        open={open}
        onToggle={() => {
          if (!open) {
            setDisclosure((current) => reopenDiffDisclosure(current, changes.length));
          }
          setOverride(!open);
        }}
      >
        <span
          className={`min-w-0 truncate tabular-nums ${
            writing ? 'shimmer-text font-medium' : 'text-muted group-hover:text-secondary'
          }`}
        >
          {label}
        </span>
        <Caret open={open} />
        <RowEnd>
          <ChangeCount tone="add" value={added} />
          <ChangeCount tone="del" value={removed} />
        </RowEnd>
      </RowToggle>
      <RowBody open={open}>
        {/* Gated on writing, not session liveness: adding the class to a settled
            group would replay the entrance on every card already shown. */}
        <div className={`space-y-2.5${writing ? ' tool-rows-live' : ''}`}>
          {shown.map((c) => (
            <DiffCard
              key={c.event.id}
              change={c.change}
              running={live && c.pending === true}
              cwd={cwd}
              onOpen={
                onOpenReviewFile
                  ? () => {
                      onOpenReviewFile(c.change.path, c.change);
                    }
                  : onOpenDiff
                    ? () => {
                        onOpenDiff(c.change);
                      }
                    : undefined
              }
            />
          ))}
          {canRevealMore && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setDisclosure((current) => revealNextDiffCards(current, changes.length));
              }}
              className="touch-target"
              labelClassName="tabular-nums"
            >
              Show next {revealCount} {revealCount === 1 ? 'edit' : 'edits'} ({hiddenCount}{' '}
              remaining)
            </Button>
          )}
        </div>
      </RowBody>
    </div>
  );
}
