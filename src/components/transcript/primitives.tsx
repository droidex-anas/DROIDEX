import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes } from 'react';
import {
  GitFork as ForkIcon,
  VoiceWave,
  ChevronRight,
  FoldVertical,
  CircleInfo,
} from '@droidex/icons';
import { useDocumentVisible } from '../../hooks/useDocumentVisible';
import { formatDuration } from '../../lib/tools';
import { openExternal } from '../../lib/onboarding';
import { useStoreSelector } from '../../hooks/useStore';
import { PROVIDER_LABELS, providerModelCatalog } from '../../features/providers/providerIdentity';
import { resetLabel } from '../../lib/usageLimit';
import type { ModelInfo, TranscriptEvent, TranscriptTurnOutline } from '@droidex/protocol';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';

/* ── Live elapsed-time hook: ticks while active and visible. ── */
export function useElapsed(startTs: number | undefined, active: boolean): number {
  const visible = useDocumentVisible();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active || !visible) return;
    setNow(Date.now());
    const id = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(id);
    };
  }, [active, visible]);
  return startTs != null ? Math.max(0, now - startTs) : 0;
}

// Open a link in the OS default browser rather than inside the Electron window.
export function openLink(e: React.MouseEvent, url: string) {
  e.preventDefault();
  e.stopPropagation();
  void openExternal(url);
}

export function httpHref(url: string): string | undefined {
  return /^https?:\/\//i.test(url) ? url : undefined;
}

/* ── Disclosure chevron. It trails the row's label and shows while the row is
   hovered, focused or open, and always on touch, where nothing hovers; its box
   is always laid out, so revealing it never moves the row. The label itself is
   the toggle, so a hidden chevron hides no action. ── */
export function Caret({ open }: { open: boolean }) {
  return (
    <ChevronRight
      aria-hidden="true"
      className={`size-icon-sm shrink-0 text-muted transition duration-150 ease-out motion-reduce:transition-none ${
        open
          ? 'rotate-90 opacity-100'
          : 'can-hover:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
      }`}
    />
  );
}

/* ── Animated expand/collapse, no chrome. Children stay mounted once opened so
   re-expanding is instant and inner state (scroll, selection) survives. ── */
export function Expand({ open, children }: { open: boolean; children: React.ReactNode }) {
  const cachedChildren = useRef<React.ReactNode>(null);
  useLayoutEffect(() => {
    if (open) cachedChildren.current = children;
  }, [open, children]);
  const renderedChildren = open ? children : cachedChildren.current;

  return (
    <div
      aria-hidden={!open}
      inert={!open}
      data-open={open || undefined}
      className={`expand-rows overflow-hidden ${
        open ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
      }`}
    >
      <div
        className={`min-h-0 overflow-hidden transition-transform duration-200 ease-smooth-out motion-reduce:transition-none ${
          open ? 'translate-y-0' : '-translate-y-1.5'
        }`}
      >
        {renderedChildren}
      </div>
    </div>
  );
}

const FOLD_LAYER = 'col-start-1 row-start-1 min-w-0';
// Only the layer coming into view fades; the other leaves at once, so the two
// readings of the same text never show through each other.
const FOLD_SHOWN = 'transition-opacity duration-fast ease-smooth-out motion-reduce:transition-none';

/* ── A fold between a short reading of something and the whole of it. Both
   share one grid cell: the short one sets the folded height and the row grows
   to the whole one while each fades into the other, so the surface around
   them keeps its width and nothing is measured. ── */
export function Fold({
  open,
  preview,
  children,
}: {
  open: boolean;
  preview: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div data-open={open || undefined} className="expand-rows">
      {/* Not clipped itself, so the folded row is exactly as tall as the preview. */}
      <div
        aria-hidden={open}
        inert={open}
        className={`${FOLD_LAYER} ${open ? 'opacity-0' : FOLD_SHOWN}`}
      >
        {preview}
      </div>
      <div
        aria-hidden={!open}
        inert={!open}
        className={`${FOLD_LAYER} min-h-0 overflow-hidden ${open ? FOLD_SHOWN : 'opacity-0'}`}
      >
        {children}
      </div>
    </div>
  );
}

// Writes text to the clipboard and reports `copied` for a short beat so the
// control can show a check mark.
export function useCopiedFlash(): { copied: boolean; copy: (text: string) => void } {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      clearTimeout(timer.current ?? undefined);
    },
    [],
  );
  const copy = (text: string) => {
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          timer.current = null;
          setCopied(false);
        }, 1200);
      },
      (error: unknown) => {
        console.warn('Copy failed', error);
      },
    );
  };
  return { copied, copy };
}

// A danger badge beside the label of a failed tool's header row; an error line
// wears it in the row's trailing column.
export function ErrorTag() {
  return <Badge tone="danger">Error</Badge>;
}

// A call the user steered or stopped away from. It did not fail, so it wears
// the neutral badge rather than the error red.
export function InterruptedTag() {
  return <Badge>Interrupted</Badge>;
}

export function firstLine(text: string): string {
  const line = text.split('\n').find((l) => l.trim()) ?? text;
  return line.trim();
}

// Turn bare URLs in captured tool output into clickable links, so a web search
// or page fetch shows the links it visited and the user can open them.
const URL_RE = /(https?:\/\/[^\s<>()[\]"'`]+)/g;
export function linkify(text: string): React.ReactNode {
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  URL_RE.lastIndex = 0;
  while ((m = URL_RE.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    let url = m[0];
    const tail = /[.,;:!?)\]}]+$/.exec(url)?.[0] ?? '';
    if (tail) url = url.slice(0, url.length - tail.length);
    nodes.push(
      <a
        key={m.index}
        href={url}
        onClick={(e) => {
          openLink(e, url);
        }}
        className="inline-link break-all text-link"
      >
        {url}
      </a>,
    );
    if (tail) nodes.push(tail);
    last = m.index + m[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes.length ? nodes : text;
}

/* ── Loading skeleton — animated neutral shimmer blocks that stand in for an
   assistant reply while a transcript restores or a fresh turn spins up. Tones
   come only from the grayscale token scale (see .skeleton-block in index.css). ── */
function SkeletonLine({ width }: { width: string }) {
  return <div className="skeleton-block h-3" style={{ width }} />;
}

export function ChatSkeleton() {
  return (
    <div className="space-y-2.5" aria-hidden="true">
      <SkeletonLine width="92%" />
      <SkeletonLine width="84%" />
      <SkeletonLine width="67%" />
    </div>
  );
}

// Two conversation turns (right-aligned prompt bubble + assistant reply) so a
// slow restore mirrors the real feed layout with zero visual surprise.
export function TranscriptSkeleton() {
  return (
    <div className="space-y-8" aria-hidden="true">
      <div className="space-y-4">
        <div className="flex justify-end">
          <div className="skeleton-block h-9 rounded-xl" style={{ width: '44%' }} />
        </div>
        <ChatSkeleton />
      </div>
      <div className="space-y-4">
        <div className="flex justify-end">
          <div className="skeleton-block h-9 rounded-xl" style={{ width: '32%' }} />
        </div>
        <div className="space-y-2.5">
          <SkeletonLine width="88%" />
          <SkeletonLine width="74%" />
          <SkeletonLine width="52%" />
        </div>
      </div>
    </div>
  );
}

// Two compact turns held at the top edge while an older page is in flight.
// The fixed parent reserves this height, so the shimmer never becomes a jump.
const PROMPT_BUBBLE_HEIGHT_CLASS = ['h-9', 'h-14', 'h-20', 'h-24'] as const;
const PROMPT_BUBBLE_HEIGHT_PX = [36, 56, 80, 96] as const;
const PROMPT_BUBBLE_WIDTHS = ['42%', '56%', '36%', '62%', '48%'] as const;
const REPLY_LINE_WIDTHS = ['92%', '86%', '94%', '79%', '88%', '90%', '84%', '76%'] as const;

// FeedRow wraps each turn_skeleton with pt-2 pb-2 (16px total vertical padding).
const TURN_SKELETON_ROW_PADDING_PX = 16;

// Height-matched placeholder for an unloaded historical turn. Renders
// immediately at the turn's estimated proportions (omitting reply lines for
// tool-only or steer-only turns) so random-access jumps and upward scrolls
// land on calm structure with zero blank flash and minimal layout shift on
// hydration.
export function TurnSkeleton({ outline }: { outline: TranscriptTurnOutline }) {
  const promptSizeIdx = Math.max(0, Math.min(3, outline.promptLines - 1));
  const promptHeightClass = PROMPT_BUBBLE_HEIGHT_CLASS[promptSizeIdx];
  const promptWidth =
    outline.promptLines > 1
      ? '68%'
      : PROMPT_BUBBLE_WIDTHS[outline.turnIndex % PROMPT_BUBBLE_WIDTHS.length];
  const innerHeightPx = Math.max(42, outline.estimatedHeightPx - TURN_SKELETON_ROW_PADDING_PX);
  const workFoldPx = outline.hasWorkFold ? 32 : 0;
  const availableReplyPx = Math.max(
    0,
    innerHeightPx - PROMPT_BUBBLE_HEIGHT_PX[promptSizeIdx] - workFoldPx - 16,
  );
  const heightBasedReplyLines = Math.ceil(availableReplyPx / 24);
  const replyCount =
    outline.replyLines > 0 ? Math.max(outline.replyLines, Math.min(96, heightBasedReplyLines)) : 0;
  const paragraphs: string[][] = [];
  if (replyCount > 0) {
    let remaining = replyCount;
    let lineOffset = 0;
    while (remaining > 0) {
      const groupSize =
        remaining <= 5 ? remaining : 4 + ((outline.turnIndex + paragraphs.length) % 2);
      const count = Math.min(remaining, groupSize);
      const lines: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const isLast = i === count - 1;
        let width: string;
        if (isLast) {
          width = (lineOffset + i) % 2 === 0 ? '56%' : '66%';
        } else {
          width =
            REPLY_LINE_WIDTHS[(outline.turnIndex + lineOffset + i) % REPLY_LINE_WIDTHS.length];
        }
        lines.push(width);
      }
      paragraphs.push(lines);
      remaining -= count;
      lineOffset += count;
    }
  }
  return (
    <div
      data-turn-skeleton={outline.turnIndex}
      aria-hidden="true"
      style={{ height: innerHeightPx }}
      className="flex flex-col justify-start overflow-hidden"
    >
      <div className="space-y-4">
        <div className="flex justify-end">
          <div
            className={`skeleton-block rounded-2xl ${promptHeightClass}`}
            style={{ width: promptWidth }}
          />
        </div>
        {outline.hasWorkFold && (
          <div className="skeleton-block h-4 rounded-md" style={{ width: '24%' }} />
        )}
        {paragraphs.length > 0 && (
          <div className="space-y-4">
            {paragraphs.map((lines, pIdx) => (
              <div key={pIdx} className="space-y-2.5">
                {lines.map((width, idx) => (
                  <SkeletonLine key={idx} width={width} />
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function EarlierHistorySkeleton() {
  return (
    <div className="mx-auto max-w-transcript space-y-2 py-1" aria-hidden="true">
      <div className="space-y-1.5">
        <div className="flex justify-end">
          <div className="h-4 overflow-hidden rounded-full bg-elevated" style={{ width: '36%' }}>
            <div className="skeleton-block h-full w-full" />
          </div>
        </div>
        <div className="space-y-1">
          <SkeletonLine width="78%" />
          <SkeletonLine width="56%" />
        </div>
      </div>
      <div className="space-y-1.5">
        <div className="flex justify-end">
          <div className="h-4 overflow-hidden rounded-full bg-elevated" style={{ width: '29%' }}>
            <div className="skeleton-block h-full w-full" />
          </div>
        </div>
        <div className="space-y-1">
          <SkeletonLine width="84%" />
          <SkeletonLine width="68%" />
        </div>
      </div>
    </div>
  );
}

/* ── Working indicator — one shimmer label, at least one 20px line tall and
   fading in, so the feed's rhythm never jumps when the cue appears. A larger
   UI size, or a step name long enough to wrap, makes it taller. ── */
export function WorkingIndicator({
  label = 'Working',
  startTs,
}: {
  label?: string;
  startTs?: number;
}) {
  const elapsed = useElapsed(startTs, true);
  const suffix = startTs != null && elapsed >= 1000 ? ` ${formatDuration(elapsed)}` : '';
  return (
    <div className="cue-enter flex min-h-5 items-center">
      <span className="shimmer-sweep text-body-strong tabular-nums">
        <span aria-live="polite">{label}</span>
        <span aria-hidden="true">{suffix}…</span>
      </span>
    </div>
  );
}

/* ── Voice mark for a row whose text was said out loud, so a spoken turn reads
   as part of the conversation without claiming to be a typed one. Sits above
   the message the way the steering mark does. ── */
export function SpokenMark() {
  return (
    <span className="flex items-center gap-1 text-caption font-medium text-muted">
      <VoiceWave className="h-3 w-3" aria-hidden />
      Spoken
    </span>
  );
}

/* ── Compaction indicator — centered, larger shimmer while compacting ── */
export function CompactingIndicator() {
  return (
    <div className="flex justify-center py-3">
      <span className="shimmer-text text-subheading" aria-live="polite">
        Compacting…
      </span>
    </div>
  );
}

// The switch record stores the ids the session ran on; a Claude Code session can
// carry the dated wire id while the catalog lists the CLI's alias, so an alias
// matches the wire id that begins with it. The id itself is the last resort.
function catalogModelName(models: readonly ModelInfo[] | undefined, id: string): string {
  const match = models?.find(
    (model) =>
      model.id === id ||
      id.startsWith(`claude-${model.id}-`) ||
      model.id.startsWith(`claude-${id}-`),
  );
  return match?.displayName ?? id;
}

export function TranscriptNotice({ event }: { event: TranscriptEvent }) {
  const models = useStoreSelector((state) =>
    event.modelSwitch
      ? providerModelCatalog(
          state.sessions[event.appSessionId].provider,
          state.models,
          state.providerStatuses,
        )
      : undefined,
  );
  // A switch the harness made by itself names the harness that made it.
  const harness = useStoreSelector((state) =>
    event.modelSwitch?.cause
      ? PROVIDER_LABELS[state.sessions[event.appSessionId].provider]
      : undefined,
  );
  const name = (id: string) => catalogModelName(models, id);
  let text: string;
  if (event.modelSwitch) {
    const { from, to, cause } = event.modelSwitch;
    const by = harness ? ` by ${harness}` : '';
    const why = cause === 'usage_limit' ? ' · usage limit reached' : '';
    text = `Model switched${by}: ${name(from)} → ${name(to)}${why}`;
  } else {
    text = `Usage limit reached · ${resetLabel(event.resetsAt, Date.now())}`;
  }
  return (
    <div
      role="status"
      className="flex items-center justify-center gap-2 py-1 text-center text-body text-muted"
    >
      <CircleInfo aria-hidden="true" className="size-icon-sm shrink-0" strokeWidth={1.5} />
      <span>{text}</span>
    </div>
  );
}

/* ── Transcript markers — a word or control between two hairlines ── */
function TranscriptDivider({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className={`flex items-center gap-3 py-1 ${className ?? ''}`}>
      <div className="h-px flex-1 bg-divider/70" />
      {children}
      <div className="h-px flex-1 bg-divider/70" />
    </div>
  );
}

/* ── Compaction divider — persistent marker once compaction has completed ── */
export function CompactionDivider({ compactType }: { compactType?: 'auto' | 'manual' }) {
  const manual = compactType === 'manual';
  const label = manual ? 'Session compacted' : 'Context automatically compacted';
  return (
    <TranscriptDivider className={manual ? 'text-secondary' : 'text-muted'}>
      <span className="flex items-center gap-1.5 text-label whitespace-nowrap">
        <FoldVertical className="size-icon-sm" />
        {label}
      </span>
    </TranscriptDivider>
  );
}

/* ── Fork divider — where a forked chat's inherited history ends ── */
export function ForkedFromDivider({ onOpenSource }: { onOpenSource: () => void }) {
  return (
    <TranscriptDivider className="text-muted">
      <Button variant="ghost" size="sm" icon={ForkIcon} onClick={onOpenSource}>
        Forked from chat
      </Button>
    </TranscriptDivider>
  );
}

/* ── New divider — where a chat opened with unread replies starts its new ones ── */
export function NewRepliesDivider() {
  return (
    <TranscriptDivider role="separator" aria-label="New messages" className="text-muted">
      <span className="text-caption">New</span>
    </TranscriptDivider>
  );
}
