import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { ChevronRight, Ellipsis, GitFork, DesignCanvas } from '@droidex/icons';
import { CountBadge } from './ui/Badge';
import { Spinner } from './ui/Spinner';
import { MAX_CHAT_TITLE_LENGTH } from '@droidex/protocol';
import { pauseAnimationsWhenOffscreen } from '../lib/offscreenAnimations';
import { formatRelativeTime } from '../lib/time';
import { opensInNewTab } from '../lib/shortcuts';
import { isEmbedded } from '../lib/embed';
import { endPlaceDrag, startPlaceDrag } from '../features/tabs/tileDrag';
import type { RowMenuAnchor } from '../hooks/useSidebarRowActions';
import { useLongPress } from '../hooks/useLongPress';
import { useViewportLayout } from '../hooks/useViewportLayout';
import type { SessionSummary, ReasoningEffort } from '@droidex/protocol';
import { ACTIVITY_LABELS, type ActivityStatus } from '../lib/sidebarActivity';
import type { FoldedStatus } from '../lib/nestedChats';
import type { SessionAttentionKind } from '../lib/sessionAttention';
import {
  ActivityStatusGlyph,
  ActivityToggleGlyph,
  asksUser,
  StateDot,
} from './ActivityStatusGlyph';
import { ActivityRowActions, ActivityRowChanges } from './SidebarActivityRow';
import { TitleSweep } from './ui/TitleSweep';
import { rowFill } from './ui/Row';
import { Tooltip } from './ui/Tooltip';
import { PrStateIcon } from './environment/GithubIcons';
import { ModelIcon, type Provider } from './ModelIcon';
import { AccountMark } from '../features/providers/AccountMark';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../features/providers/providerIdentity';
import type { PrKind } from '../lib/github';
import type { GitDiffStat, PrChecksRollup } from '../types/vcs';
import type { SessionWorkspaceContext } from '../lib/workspaces';
// Fetched when the pointer first reaches a row, well before its card shows,
// so the list itself stays light.
const loadHoverCard = () => import('./SidebarSessionHoverCard');
const SidebarSessionHoverCard = lazy(async () => {
  const module = await loadHoverCard();
  return { default: module.SidebarSessionHoverCard };
});

const AutomationSessionBadge = lazy(async () => {
  const module = await import('../features/automations/AutomationSessionBadge');
  return { default: module.AutomationSessionBadge };
});

// Row controls are bare icons over the row: hover brightens the glyph instead
// of adding a filled square on top of the row's own hover tint. The slot lets
// the pointer through to the row while the control is hidden.
export const HOVER_SLOT = 'pointer-events-none absolute top-1/2 -translate-y-1/2';
const ROW_ACTION =
  'flex size-6 cursor-pointer items-center justify-center rounded-sm text-muted transition hover:text-primary group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100';
export const HOVER_ACTION = `${ROW_ACTION} pointer-events-none opacity-0`;
// The "..." trigger also rests visible where nothing can hover, with a 44px
// hit area on a phone around its 24px glyph.
const MENU_ACTION = `${ROW_ACTION} pointer-events-auto can-hover:pointer-events-none can-hover:opacity-0 phone:before:absolute phone:before:-inset-2.5`;

// The 24px hover target is centred on the glyph inside the row's 12px inset.
export const hoverInset = 'calc(var(--size-icon-md) / 2)';

// Hover-swapped slots hide while the row's own hover controls take their
// place, and for good where nothing hovers and the "..." trigger rests there.
export const HIDE_ON_HOVER =
  'invisible can-hover:visible group-hover:invisible group-focus-within:invisible';

function HarnessMark({
  provider,
  label,
  className = '',
}: {
  provider: Provider;
  label: string;
  className?: string;
}) {
  return (
    <span
      role="img"
      aria-label={label}
      className={`harness-mark flex w-icon-md shrink-0 justify-center text-muted ${className}`}
    >
      <ModelIcon provider={provider} size={14} />
    </span>
  );
}

function FoldedGlyph({ status }: { status: FoldedStatus }) {
  if (status === 'review') return <StateDot asking={false} />;
  if (status === 'working') {
    return <Spinner className="size-icon-sm shrink-0 motion-safe:animate-spin-slow" />;
  }
  return <ActivityStatusGlyph status={status} decorative />;
}

export interface SessionRowProps {
  session: SessionSummary;
  // Effective title: the app-level rename override when set, else the
  // harness-generated title. Resolved by the parent (see lib/chatMetadata).
  title: string;
  active: boolean;
  unread: boolean;
  running: boolean;
  // The chat's own turn is idle but at least one of its agents is still working.
  agentsWorking: boolean;
  attention: SessionAttentionKind | null;
  // What the chats this one started wait on the user for, listed in its Needs You.
  needsYouCount: number;
  activityStatus: ActivityStatus;
  modelLabel: string;
  // The effort the shown model can actually run; unset stays provider-managed.
  modelReasoningEffort?: ReasoningEffort;
  modelUltracode?: boolean;
  workspace: SessionWorkspaceContext;
  // Activity view: the row leads with its status mark.
  inbox: boolean;
  // Activity view only: a second line saying why the chat is listed.
  detail?: string;
  // Activity view only: buttons for the chat's next step, on a line under the reason.
  actionable?: boolean;
  // Activity view only: the uncommitted changes in the worktree this chat owns.
  changes?: GitDiffStat;
  // Linked pull request state, with its check rollup as the icon's dot. List
  // rows lead with it; inbox rows show it beside the harness mark.
  pr?: { watching?: boolean; kind: PrKind; checks?: PrChecksRollup | null; number: number };
  // A chat a design send created, which opens as a design.
  design: boolean;
  // A fork still carrying its source's name: its place among that chat's forks.
  forkNumber?: number;
  // The chat sits under the one that started it.
  nested?: boolean;
  // How many chats sit under this one, and what the ones folded away wait for or do.
  nestedCount?: number;
  nestedOpen?: boolean;
  foldedStatus?: FoldedStatus | undefined;
  onToggleNested?: (appSessionId: string) => void;
  renaming: boolean;
  now: number;
  onSelect: (appSessionId: string) => void;
  onOpenInTab: (appSessionId: string) => void;
  onMenu: (appSessionId: string, anchor: RowMenuAnchor) => void;
  onRenameCommit: (appSessionId: string, title: string) => void;
  onRenameCancel: () => void;
  // Activity view only: the status mark doubles as a control that settles the
  // chat, or reopens a settled one. Absent when the chat cannot be settled.
  onToggleSettled?: (session: SessionSummary) => void;
  // Opens the chat with its composer focused.
  onReply: (appSessionId: string) => void;
}

export function areSessionRowPropsEqual(prev: SessionRowProps, next: SessionRowProps): boolean {
  return (
    prev.session.appSessionId === next.session.appSessionId &&
    prev.session.provider === next.session.provider &&
    prev.title === next.title &&
    prev.session.updatedAt === next.session.updatedAt &&
    prev.active === next.active &&
    prev.unread === next.unread &&
    prev.running === next.running &&
    prev.agentsWorking === next.agentsWorking &&
    prev.attention === next.attention &&
    prev.needsYouCount === next.needsYouCount &&
    prev.activityStatus === next.activityStatus &&
    prev.modelLabel === next.modelLabel &&
    prev.modelReasoningEffort === next.modelReasoningEffort &&
    prev.modelUltracode === next.modelUltracode &&
    prev.workspace === next.workspace &&
    prev.inbox === next.inbox &&
    prev.detail === next.detail &&
    prev.actionable === next.actionable &&
    prev.changes === next.changes &&
    prev.session.droidProfile === next.session.droidProfile &&
    prev.session.reasoningEffort === next.session.reasoningEffort &&
    (prev.session.fastMode ?? false) === (next.session.fastMode ?? false) &&
    prev.pr?.kind === next.pr?.kind &&
    prev.pr?.watching === next.pr?.watching &&
    prev.pr?.checks === next.pr?.checks &&
    prev.pr?.number === next.pr?.number &&
    prev.design === next.design &&
    prev.forkNumber === next.forkNumber &&
    prev.nested === next.nested &&
    prev.nestedCount === next.nestedCount &&
    prev.nestedOpen === next.nestedOpen &&
    prev.foldedStatus === next.foldedStatus &&
    prev.onToggleNested === next.onToggleNested &&
    prev.renaming === next.renaming &&
    prev.now === next.now &&
    prev.onSelect === next.onSelect &&
    prev.onOpenInTab === next.onOpenInTab &&
    prev.onMenu === next.onMenu &&
    prev.onRenameCommit === next.onRenameCommit &&
    prev.onRenameCancel === next.onRenameCancel &&
    prev.onToggleSettled === next.onToggleSettled &&
    prev.onReply === next.onReply
  );
}

// How far a hovered title slides to show its end: none when it fits, or when
// the user asked for less motion.
function marqueeTravelPx(title: HTMLElement): number {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 0;
  const px = title.scrollWidth - title.clientWidth;
  return px > 4 ? px : 0;
}

// `running` is derived by the parent so this row can skip unrelated store updates.
export const SessionRow = memo(function SessionRow({
  session,
  title,
  active,
  unread,
  running,
  agentsWorking,
  attention,
  needsYouCount,
  activityStatus,
  modelLabel,
  modelReasoningEffort,
  modelUltracode = false,
  workspace,
  inbox,
  detail,
  actionable = false,
  changes,
  pr,
  design,
  forkNumber,
  nested = false,
  nestedCount = 0,
  nestedOpen = false,
  foldedStatus,
  onToggleNested,
  renaming,
  now,
  onSelect,
  onOpenInTab,
  onMenu,
  onRenameCommit,
  onRenameCancel,
  onToggleSettled,
  onReply,
}: SessionRowProps) {
  // Set once Enter/Escape settles the edit so the blur that follows the
  // input's unmount does not commit (or commit twice). Reset on every focus.
  const renameHandled = useRef(false);
  const titleRef = useRef<HTMLSpanElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const rowButtonRef = useRef<HTMLButtonElement>(null);
  const actionsButtonRef = useRef<HTMLButtonElement>(null);
  const wasRenaming = useRef(false);
  const { touch } = useViewportLayout();
  const longPress = useLongPress((point) => {
    onMenu(session.appSessionId, {
      anchorRef: rowButtonRef,
      anchorPoint: { x: point.clientX, y: point.clientY },
    });
  });
  // One callback keeps the object ref (hover checks) and the offscreen
  // observer registration in step with the row element's lifetime.
  const setRowRef = useCallback((row: HTMLDivElement | null) => {
    rowRef.current = row;
    const stopObserving = pauseAnimationsWhenOffscreen(row);
    return () => {
      rowRef.current = null;
      stopObserving?.();
    };
  }, []);
  const [marqueePx, setMarqueePx] = useState(0);
  const timeLabel = formatRelativeTime(session.updatedAt, now);
  // Every row names the harness. Inbox rows lead with their state, and those
  // waiting on the user or just finished add a second line saying why.
  const twoLine = detail !== undefined;
  // The main agent sleeps through a wave of agents and wakes when it finishes,
  // so a chat with no turn of its own in flight can still be working. It keeps
  // the spinning mark and says what is true when the label is read out.
  const agentsAlone = !running && agentsWorking;
  const working = (running || agentsAlone) && !attention;
  // Same purple and shimmer the effort control gives ultra and Ultracode, and a
  // wave of agents, which is where both do their work.
  const ultra = working && (agentsAlone || modelUltracode || session.reasoningEffort === 'ultra');
  const settled = activityStatus === 'settled';
  const fill = rowFill(active);
  const hoverTop = twoLine ? 'calc(10px + var(--line-height-body) / 2)' : undefined;
  const harnessMark = (
    <HarnessMark
      provider={PROVIDER_MARKS[session.provider]}
      label={`${PROVIDER_LABELS[session.provider]} chat`}
      // On one line the "..." menu trigger takes the mark's place on hover.
      className={twoLine ? '' : HIDE_ON_HOVER}
    />
  );
  // What is new takes the last slot, on the side where Bot and the bell show theirs.
  // Only Activity reads replies for a question, so here such a reply is just unread.
  const blocked = asksUser(activityStatus) && activityStatus !== 'reply';
  const isNew = !inbox && !working && (blocked || unread);
  const trailingMark = isNew ? (
    // Faded, not hidden, so a focused row still says what it asks for. On touch
    // the "..." trigger rests in the last slot, so it stands before it, in place
    // of the time.
    <StateDot
      asking={blocked}
      label={blocked ? ACTIVITY_LABELS[activityStatus] : undefined}
      className={`w-icon-md ${touch ? 'mr-6' : 'transition-opacity group-hover:opacity-0 group-focus-within:opacity-0'}`}
    />
  ) : (
    harnessMark
  );
  const accountMark = <AccountMark profile={session.droidProfile} />;
  const needsYouBadge = needsYouCount > 0 && (
    <CountBadge
      size="sm"
      tone="new"
      role="img"
      aria-label={`${String(needsYouCount)} waiting on you`}
      data-testid="session-row-needs-you"
    >
      {needsYouCount}
    </CountBadge>
  );
  // Its own spinner, or a count of what waits on the user, already says more.
  const saysMore = working || needsYouCount > 0;
  const foldedMark = saysMore && foldedStatus === 'working' ? undefined : foldedStatus;
  const tally = nestedCount > 0 && !nestedOpen && (
    <span
      aria-hidden="true"
      className="flex shrink-0 items-center gap-1 text-caption tabular-nums text-muted"
    >
      {foldedMark && <FoldedGlyph status={foldedMark} />}
      {nestedCount}
    </span>
  );
  const timeTone = unread ? 'text-primary font-medium' : 'text-muted';

  // Return focus to the row when the inline editor closes, unless the user
  // already moved focus elsewhere (e.g. clicked another row).
  useEffect(() => {
    if (wasRenaming.current && !renaming && document.activeElement === document.body) {
      rowButtonRef.current?.focus();
    }
    wasRenaming.current = renaming;
  }, [renaming]);

  // A title longer than the sidebar rests truncated ("name…"); hovering the
  // row sweeps it left to reveal the full name, then slides back. The overflow
  // is measured on every hover, since fonts and sidebar width can change, and
  // again when a new name arrives under the pointer.
  const handleRowEnter = () => {
    void loadHoverCard();
    if (titleRef.current) setMarqueePx(marqueeTravelPx(titleRef.current));
  };
  useLayoutEffect(() => {
    const el = titleRef.current;
    if (el && rowRef.current?.matches(':hover')) setMarqueePx(marqueeTravelPx(el));
  }, [title]);
  const marquee = marqueePx > 0;
  // Scale the right-edge fade with the overflow so a barely-overflowing title
  // is not revealed entirely inside the faded zone.
  const marqueeFade = Math.min(20, Math.max(6, Math.round(marqueePx / 2)));

  // Rename mode swaps the row for an inline editor: Enter/blur commits, Escape
  // cancels. A blank commit clears the override (back to the generated title).
  if (renaming) {
    return (
      <div
        className={`flex min-h-control-md items-center gap-2.5 pr-2 ${nested ? 'pl-7' : 'pl-3'}`}
      >
        <span className="w-icon-md shrink-0" />
        <input
          autoFocus
          defaultValue={title}
          maxLength={MAX_CHAT_TITLE_LENGTH}
          aria-label={`Rename ${title}`}
          onFocus={(e) => {
            renameHandled.current = false;
            e.currentTarget.select();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              renameHandled.current = true;
              onRenameCommit(session.appSessionId, e.currentTarget.value);
            } else if (e.key === 'Escape') {
              // The menu closes before rename starts, so no other escape layer
              // is open and this Escape always reaches the input.
              renameHandled.current = true;
              onRenameCancel();
            }
          }}
          onBlur={(e) => {
            if (!renameHandled.current) onRenameCommit(session.appSessionId, e.currentTarget.value);
          }}
          className="min-w-0 flex-1 rounded-sm bg-elevated px-1.5 py-0.5 text-body text-primary"
        />
      </div>
    );
  }

  // Line two says why the chat is listed: a finished chat with what it left to
  // look at, and a working one after where it runs.
  let reason: ReactNode = detail;
  if (actionable && (activityStatus === 'review' || activityStatus === 'ship')) {
    reason = (
      <ActivityRowChanges status={activityStatus} changes={changes} detail={detail} pr={pr} />
    );
  } else if (!actionable && workspace.kind !== 'none') {
    reason = `${workspace.workspaceName} · ${detail ?? ''}`;
  }

  const prIcon = pr && (
    <PrStateIcon kind={pr.kind} size={14} checks={pr.checks} watching={pr.watching} />
  );
  const spinner = (
    <Spinner
      // The stroke takes its colour from the text token, so the purple eases in
      // and out as the main agent sleeps and wakes.
      className={`size-icon-sm shrink-0 transition-colors duration-300 ${ultra ? 'text-ultra ' : ''}motion-safe:animate-spin-slow`}
      aria-label={
        agentsAlone
          ? 'agents working'
          : ultra
            ? `working on ${modelUltracode ? 'ultracode' : 'ultra'}`
            : 'working'
      }
    />
  );

  const restingMark = () => {
    // A folded group names a failure, so unfolded the chat it was does.
    if (nested && activityStatus === 'failed') return <ActivityStatusGlyph status="failed" />;
    if (prIcon) return prIcon;
    if (design) return <DesignCanvas className="size-icon-sm" role="img" aria-label="Design" />;
    if (session.lineage?.kind === 'fork') {
      return <GitFork className="size-icon-sm" role="img" aria-label="Forked chat" />;
    }
    return null;
  };

  const leadingMark = () => {
    if (inbox) {
      if (working) return spinner;
      // The mark yields to the settle control on hover when the chat can be settled.
      const yields = onToggleSettled ? 'inbox-mark' : '';
      return <ActivityStatusGlyph status={activityStatus} className={yields} />;
    }
    // List rows keep the slot for what the chat is. A working one spins there, and
    // gives way to its pull request on hover.
    if (working && prIcon) {
      return (
        <span className="relative flex">
          <span className="flex transition-opacity group-hover:opacity-0">{spinner}</span>
          <span className="absolute inset-0 flex items-center justify-center opacity-0 transition-opacity group-hover:opacity-100">
            {prIcon}
          </span>
        </span>
      );
    }
    return working ? spinner : restingMark();
  };

  const titleLine = (
    <span className="flex min-w-0 flex-1 items-center gap-1.5">
      <span
        className="block min-w-0 flex-1 overflow-hidden"
        style={
          marquee
            ? // The travel is set here rather than on the title, which a new
              // name remounts mid-hover. The right edge fades so the sliding
              // title never collides with the hover "..." button.
              ({
                '--title-marquee-x': `${String(-marqueePx)}px`,
                '--title-marquee-duration': `${String(Math.min(10, 2.5 + marqueePx / 50))}s`,
                maskImage: `linear-gradient(to right, black calc(100% - ${String(marqueeFade)}px), transparent)`,
                WebkitMaskImage: `linear-gradient(to right, black calc(100% - ${String(marqueeFade)}px), transparent)`,
              } as CSSProperties)
            : undefined
        }
      >
        {/* Follows the chat header's sweep a beat later. */}
        <TitleSweep
          ref={titleRef}
          title={title}
          delayMs={80}
          className={`block whitespace-nowrap text-body ${marquee ? 'title-marquee' : 'title-fade-end overflow-hidden'} ${
            active || unread ? 'text-primary' : 'text-secondary'
          } ${unread && !active ? 'font-semibold' : ''}`}
        />
      </span>
      {forkNumber !== undefined && (
        <span className="shrink-0 text-caption tabular-nums text-muted">fork {forkNumber}</span>
      )}
    </span>
  );

  return (
    <div
      ref={setRowRef}
      // A row with buttons takes its fill on the whole block, buttons included.
      className={`group relative ${actionable ? fill : ''}`}
      onMouseEnter={handleRowEnter}
      // The keyboard reaches a row without the pointer, and its card shows at once.
      onFocus={() => {
        void loadHoverCard();
      }}
      onMouseLeave={() => {
        setMarqueePx(0);
      }}
    >
      {/* The card names what the row has no room for: the whole title, and
          where and on what the chat runs. */}
      <Tooltip
        variant="card"
        placement="right-start"
        disabled={touch}
        className="block"
        label={
          <Suspense fallback={null}>
            <SidebarSessionHoverCard
              provider={session.provider}
              title={title}
              timeLabel={timeLabel}
              modelLabel={modelLabel}
              reasoningEffort={modelReasoningEffort}
              ultracode={modelUltracode}
              fastMode={session.fastMode ?? false}
              activityStatus={activityStatus}
              workspace={workspace}
            />
          </Suspense>
        }
      >
        <button
          ref={rowButtonRef}
          data-testid="session-row"
          data-app-session-id={session.appSessionId}
          aria-current={active ? 'true' : undefined}
          // Dropped on the chat area, a chat splits a tile or takes its place.
          // A finger's hold opens the row's menu instead.
          draggable={!touch && !isEmbedded()}
          onDragStart={(e) => {
            startPlaceDrag(e, { kind: 'chat', appSessionId: session.appSessionId, design });
          }}
          onDragEnd={endPlaceDrag}
          onClick={(e) => {
            if (opensInNewTab(e)) onOpenInTab(session.appSessionId);
            else onSelect(session.appSessionId);
          }}
          onMouseDown={(e) => {
            // Middle press would otherwise start the browser's autoscroll.
            if (e.button === 1) e.preventDefault();
          }}
          onAuxClick={(e) => {
            if (opensInNewTab(e)) onOpenInTab(session.appSessionId);
          }}
          {...longPress}
          className={`flex w-full cursor-pointer ${twoLine ? 'items-start py-2.5' : 'min-h-control-md items-center phone:min-h-control-touch'} gap-2.5 rounded-md pr-3 text-left ${nested ? 'pl-7' : 'pl-3'} ${
            actionable ? '' : fill
          }`}
        >
          {/* On two-line rows the mark sits in a box the height of the title
            line, so it aligns with the title rather than between the lines.
            The ultra shimmer sits on the slot, not the spinner: it and the spin
            are both `animation` shorthands and would overwrite each other. */}
          <span
            style={twoLine ? { height: 'var(--line-height-body)' } : undefined}
            className={`flex w-icon-md shrink-0 items-center justify-center ${
              ultra ? 'effort-dot-ultra ' : ''
            }text-muted group-hover:text-secondary`}
          >
            {leadingMark()}
          </span>
          {unread && <span className="sr-only">Unread:</span>}
          {twoLine ? (
            <span className="min-w-0 flex-1">
              <span
                style={{ height: 'var(--line-height-body)' }}
                className="flex min-w-0 items-center gap-2"
              >
                {titleLine}
                {needsYouBadge}
                {accountMark}
                <Suspense fallback={null}>
                  <AutomationSessionBadge appSessionId={session.appSessionId} />
                </Suspense>
                {/* The "..." menu trigger takes this slot on hover. */}
                <span className={`shrink-0 text-caption tabular-nums ${timeTone} ${HIDE_ON_HOVER}`}>
                  {working ? 'Working' : timeLabel}
                </span>
              </span>
              {/* While the chat works, its live activity shimmers. */}
              <span className="mt-1 flex min-w-0 items-center gap-2 text-caption text-muted">
                <span
                  className={`min-w-0 flex-1 truncate ${working ? 'shimmer-text' : ''}`}
                  title={actionable && typeof reason === 'string' ? reason : undefined}
                >
                  {reason}
                </span>
                {!actionable && prIcon}
                {harnessMark}
              </span>
            </span>
          ) : (
            <>
              {titleLine}
              {needsYouBadge}
              {accountMark}
              <Suspense fallback={null}>
                <AutomationSessionBadge appSessionId={session.appSessionId} />
              </Suspense>
              {tally}
              <span className="ml-1 flex shrink-0 items-center gap-2">
                {inbox && prIcon}
                {!(touch && isNew) && (
                  <span className={`w-8 text-right text-caption tabular-nums ${timeTone}`}>
                    {timeLabel}
                  </span>
                )}
                {trailingMark}
              </span>
            </>
          )}
        </button>
      </Tooltip>
      {actionable && (
        // Lined up under the title. A press between the buttons opens the chat
        // like the rest of the row.
        <div
          className="flex cursor-pointer gap-2.5 px-3 pb-2.5"
          onClick={(e) => {
            if (!(e.target as HTMLElement).closest('button')) onSelect(session.appSessionId);
          }}
        >
          <span className="w-icon-md shrink-0" />
          <div className="flex min-w-0 flex-1 flex-wrap gap-2">
            <ActivityRowActions
              appSessionId={session.appSessionId}
              status={activityStatus}
              active={active}
              onOpen={() => {
                onSelect(session.appSessionId);
              }}
              onReply={() => {
                onReply(session.appSessionId);
              }}
              onSettle={() => {
                onToggleSettled?.(session);
              }}
            />
          </div>
        </div>
      )}
      {/* In the inbox the status mark becomes the settle control on hover: one
          click closes a task without the menu; on a settled row it reopens. */}
      {onToggleSettled && !working && (
        <Tooltip
          label={settled ? 'Reopen task' : 'Mark as settled'}
          className={HOVER_SLOT}
          style={{ top: hoverTop, left: hoverInset }}
        >
          <button
            type="button"
            aria-label={settled ? `Reopen ${title}` : `Mark ${title} as settled`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSettled(session);
            }}
            className={`${HOVER_ACTION} inbox-mark-control ${
              settled ? 'hover:text-primary' : 'hover:text-success'
            }`}
          >
            <ActivityToggleGlyph settled={settled} />
          </button>
        </Tooltip>
      )}
      {/* The chevron stands in the row's own inset, so the marks and titles of
          every row stay in line. */}
      {nestedCount > 0 && (
        <span className={`${HOVER_SLOT} left-0`}>
          <button
            type="button"
            aria-expanded={nestedOpen}
            onClick={() => {
              onToggleNested?.(session.appSessionId);
            }}
            className="touch-target pointer-events-auto flex size-control-sm cursor-pointer items-center rounded-md text-muted transition-colors hover:text-primary group-hover:text-secondary"
          >
            <ChevronRight
              className={`-ml-px size-icon-sm transition-transform ${nestedOpen ? 'rotate-90' : ''}`}
            />
            {/* Text, not an aria-label, which would show as a tip over the row above. */}
            <span className="sr-only">
              {nestedCount} started by {title}
              {foldedStatus && `: ${ACTIVITY_LABELS[foldedStatus]}`}
            </span>
          </button>
        </span>
      )}
      {/* On hover the trailing harness mark becomes the "..." menu trigger.
          It stays tabbable while hidden so keyboard users can reach it;
          opacity (not display) keeps it in the tab order. */}
      <Tooltip
        label="Chat actions"
        // Beside the sidebar rather than over the row above.
        placement="right"
        className={HOVER_SLOT}
        style={{ top: hoverTop, right: hoverInset }}
      >
        <button
          ref={actionsButtonRef}
          type="button"
          aria-label={`Actions for ${title}`}
          onClick={(e) => {
            e.stopPropagation();
            onMenu(session.appSessionId, { anchorRef: actionsButtonRef });
          }}
          className={MENU_ACTION}
        >
          <Ellipsis className="size-icon-md" />
        </button>
      </Tooltip>
    </div>
  );
}, areSessionRowPropsEqual);
