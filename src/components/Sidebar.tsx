import { ACTIVITY_LABELS, canSettleSession } from '../lib/sidebarActivity';
import { organizeChat } from '../lib/commands';
import { Fragment, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStoreApi, useStoreDispatch, useStoreSelector, type AppState } from '../hooks/useStore';
import { useDocumentVisible } from '../hooks/useDocumentVisible';
import { pickDirectory } from '../lib/desktop';
import { BrandMark } from './BrandMark';
import { ChatPlus, Search, SquarePen } from '@droidex/icons';
import { Button } from './ui/Button';
import { Row } from './ui/Row';
import { Tooltip } from './ui/Tooltip';
import { ScrollEdgeFade } from './ui/ScrollEdgeFade';
import { useScrolling } from './ui/useScrolling';
import { useViewportLayout } from '../hooks/useViewportLayout';
import { UnreadFilterButton } from './UnreadFilterButton';
import { buildWorkspaceSections, resolveNewChatCwd, type WorkspaceScope } from '../lib/workspaces';
import { SidebarCustomize } from './SidebarCustomize';
import { useSidebarActivity } from '../hooks/useSidebarActivity';
import { compareSidebarSessions } from '../lib/sidebarActivity';
import { SECTION_GAP, SECTION_GAP_BELOW } from './SidebarSectionHeading';
import { Expand, SidebarWorkspaceList } from './SidebarWorkspaceList';
import {
  chatDisplayTitle,
  forkNumbers,
  isChatHidden,
  isChatPinned,
  isDesignChat,
  linkedPr,
  type ChatPullRequest,
  pinnedChats,
} from '../lib/chatMetadata';
import { useSidebarRowActions } from '../hooks/useSidebarRowActions';
import { useSessionWorkspaceContexts } from '../hooks/useSessionWorkspaceContexts';
import { sessionModelDisplay } from '../features/providers/sessionModelDisplay';
import { useForkChat } from '../hooks/useForkChat';
import { LazyBoundary } from './ui/LazyBoundary';
import { toast } from '../lib/toast';
import { asksUser } from './ActivityStatusGlyph';
import { SessionRow, type FoldedStatus, type SessionRowProps } from './SidebarSessionRow';
import { prNewsAt, prWatchOn } from '../lib/prWatches';
import { sameSessionsExceptTelemetry, sessionIsLive, sessionIsUnread } from '../lib/sessions';
import { isListedChat } from '../lib/listedChats';
import { prKind } from '../lib/github';
import { sessionAttention } from '../lib/sessionAttention';
import { canStandAlone, nestChats, type ChatPlaces, type SessionSummary } from '@droidex/protocol';
import { sessionResumeId } from '../features/providers/providerIdentity';
import { formatChord } from '../lib/shortcuts';
import { WINDOW_CONTROLS_END_PX } from '../lib/windowChrome';
import { SidebarFooter } from './SidebarFooter';
import { closeBotChat, useBotChatOpen } from './bots/botChatOpen';
import { SidebarNavigation } from './SidebarNavigation';
import { SidebarNewProject, SidebarProjects } from '../features/projects/SidebarProjects';
import { activeGrid } from '../features/tabs/tabStrip';

const loadSessionContextMenu = () => import('./SessionContextMenu');
const SessionContextMenu = lazy(loadSessionContextMenu);
const NestChatPicker = lazy(() => import('./NestChatPicker'));
// The row shows once Bot reports in, so its face and styles stay out of the first load.
const SidebarBotRow = lazy(async () => {
  const module = await import('./bots/SidebarBotRow');
  return { default: module.SidebarBotRow };
});
// The views other than Workspaces load when picked, out of the first load too.
const SidebarActivity = lazy(async () => {
  const module = await import('./SidebarActivity');
  return { default: module.SidebarActivity };
});
const SidebarPullRequests = lazy(async () => {
  const module = await import('./SidebarPullRequests');
  return { default: module.SidebarPullRequests };
});
// Reaching into the sidebar fetches the chat menu, so a right-click opens it at once.
const preloadSessionContextMenu = () => {
  void loadSessionContextMenu().catch(() => undefined);
};

function selectSidebarState(current: AppState) {
  return {
    activeAppSessionId: current.activeAppSessionId,
    // A chat's own map of running agents, not the child sessions themselves:
    // this one is rewritten only when an agent starts or stops.
    agentsWorkingByParent: current.agentsWorkingByParent,
    chatMetadata: current.chatMetadata,
    prWatches: current.prWatches,
    needsYou: current.needsYou,
    draftChat: current.draftChat,
    mainView: current.mainView,
    models: current.models,
    providerStatuses: current.providerStatuses,
    pendingPermissions: current.pendingPermissions,
    pendingQuestions: current.pendingQuestions,
    pendingSecrets: current.pendingSecrets,
    sessionLastSeen: current.sessionLastSeen,
    sessionOrder: current.sessionOrder,
    sessions: current.sessions,
  };
}

type SidebarState = ReturnType<typeof selectSidebarState>;

// Token/context telemetry rewrites session objects on every streaming frame,
// but none of those readings appears in the sidebar. Compare each summary
// display-wise so a background fleet cannot re-sort and re-render the list
// once per frame; updatedAt, streaming state, titles, modes and workspace
// fields still invalidate normally.
function equalSidebarState(previous: SidebarState, next: SidebarState): boolean {
  return (
    previous.activeAppSessionId === next.activeAppSessionId &&
    Object.is(previous.agentsWorkingByParent, next.agentsWorkingByParent) &&
    Object.is(previous.chatMetadata, next.chatMetadata) &&
    previous.prWatches === next.prWatches &&
    previous.needsYou === next.needsYou &&
    Object.is(previous.draftChat, next.draftChat) &&
    previous.mainView === next.mainView &&
    Object.is(previous.models, next.models) &&
    Object.is(previous.providerStatuses, next.providerStatuses) &&
    Object.is(previous.pendingPermissions, next.pendingPermissions) &&
    Object.is(previous.pendingQuestions, next.pendingQuestions) &&
    Object.is(previous.pendingSecrets, next.pendingSecrets) &&
    Object.is(previous.sessionLastSeen, next.sessionLastSeen) &&
    Object.is(previous.sessionOrder, next.sessionOrder) &&
    sameSessionsExceptTelemetry(previous.sessions, next.sessions)
  );
}

export default function Sidebar({
  workspaceScopes,
  onNavigate,
}: {
  workspaceScopes: WorkspaceScope[];
  /** Called after the sidebar takes the user somewhere: the phone drawer closes. */
  onNavigate?: () => void;
}) {
  const dispatch = useStoreDispatch();
  const state = useStoreSelector(selectSidebarState, equalSidebarState);
  const activeSession = state.activeAppSessionId ? state.sessions[state.activeAppSessionId] : null;
  const searchShortcut = useStoreSelector((current) => current.shortcutBindings.openSearch);
  // A touch device has no keyboard to press the chord with.
  const { touch } = useViewportLayout();
  // The unread-only filter (Codex-style bell toggle) belongs to the sidebar,
  // not the root store.
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [optionsSlot, setOptionsSlot] = useState<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrolling(scrollRef);
  const translucentSidebar = useStoreSelector((current) => current.theme.translucentSidebar);

  const documentVisible = useDocumentVisible();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!documentVisible) return;
    setNow(Date.now());
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 30_000);
    return () => {
      clearInterval(timer);
    };
  }, [documentVisible]);

  // The Bot's chat covers the active one, which then is not the one in front.
  const activeId = useBotChatOpen() ? null : state.activeAppSessionId;
  const activity = useSidebarActivity({ ...state, activeAppSessionId: activeId }, now);
  const { preferences, view, statusFor, sectionFor, reasonFor, inScope, changesFor } = activity;
  const lastSeen = state.sessionLastSeen;
  const chatMetadata = state.chatMetadata;
  const isUnread = useCallback(
    (m: SessionSummary) =>
      sessionIsUnread(
        m,
        activeId,
        lastSeen[m.appSessionId],
        prNewsAt(state.prWatches, m.appSessionId),
      ),
    [activeId, lastSeen, state.prWatches],
  );

  // Counting what the list cannot show would leave unread-only empty with a
  // badge still on it.
  const unreadCount = useMemo(
    () =>
      state.sessionOrder
        .map((id) => state.sessions[id])
        .filter(Boolean)
        .filter((m) => isListedChat(m) && !isChatHidden(chatMetadata[m.appSessionId]))
        .filter(isUnread).length,
    [state.sessionOrder, state.sessions, chatMetadata, isUnread],
  );

  const markAllSessionsRead = useCallback(() => {
    dispatch({ type: 'MARK_ALL_SESSIONS_READ', seenAt: Date.now() });
    setUnreadOnly(false);
  }, [dispatch]);

  const startChat = (cwd: string) => {
    dispatch({ type: 'START_CHAT', cwd, executionMode: cwd ? 'worktree' : 'local' });
    onNavigate?.();
  };

  const pickAndChat = async () => {
    const dir = await pickDirectory();
    if (!dir) return;
    dispatch({ type: 'ADD_WORKSPACE', cwd: dir });
    startChat(dir);
  };

  // New chat follows the active session: workspace chats stay in that folder,
  // folder-less Chats stay folder-less. Draft cwd is only used when nothing is
  // selected (see resolveNewChatCwd).
  const newChat = () => {
    startChat(resolveNewChatCwd(activeSession, state.draftChat));
  };

  // The Activity view sorts its sections newest first and shows every one, so
  // the ordering and status filter apply only to the other views.
  const inbox = view === 'activity';
  const order = inbox ? 'recent' : preferences.order;
  const filter = inbox ? 'all' : preferences.filter;
  const compareRows = useCallback(
    (a: SessionSummary, b: SessionSummary) => compareSidebarSessions(a, b, order, chatMetadata),
    [order, chatMetadata],
  );
  // The Activity view is an inbox, so it also drops chats that aged out of scope.
  const visibleSessions = useMemo(() => {
    const listed = state.sessionOrder
      .map((id) => state.sessions[id])
      .filter(Boolean)
      .filter(isListedChat)
      .filter((m) => !isChatHidden(chatMetadata[m.appSessionId]) && (!unreadOnly || isUnread(m)))
      .filter((m) => filter === 'all' || sectionFor(m) === filter);
    const inScope = inbox ? listed.filter((m) => activity.inScope(m, now)) : listed;
    return inScope.sort(compareRows);
  }, [
    state.sessionOrder,
    state.sessions,
    chatMetadata,
    unreadOnly,
    isUnread,
    sectionFor,
    filter,
    compareRows,
    inbox,
    inScope,
    now,
  ]);
  const { unfolded } = preferences;
  // Every listed chat in its open folder, before any is nested.
  const sections = useMemo(
    () =>
      view === 'workspaces'
        ? buildWorkspaceSections(
            workspaceScopes.map((scope) => scope.cwd),
            visibleSessions.filter((m) => !isChatPinned(chatMetadata[m.appSessionId])),
            {
              executionCwds: new Map(
                workspaceScopes.map((scope) => [scope.cwd, scope.executionCwds]),
              ),
            },
          )
        : [],
    [view, visibleSessions, chatMetadata, workspaceScopes],
  );
  const inFolders = useMemo(() => new Set(sections.flatMap((ws) => ws.sessions)), [sections]);
  // Activity places a chat by its state, and Pull requests by its pull requests,
  // before what it is nested under. Only Workspaces leaves out closed folders.
  const places = useMemo<ChatPlaces<SessionSummary>>(() => {
    const prUrls = (m: SessionSummary) =>
      chatMetadata[m.appSessionId]?.pullRequests
        ?.map((pr) => pr.url)
        .sort()
        .join('\n');
    return {
      organization: (id) => chatMetadata[id],
      isFolderOpen: (m) => view !== 'workspaces' || inFolders.has(m),
      standsAlone: (chat, row) =>
        inbox || (view === 'pull-requests' && prUrls(chat) !== prUrls(row)),
    };
  }, [inbox, view, chatMetadata, inFolders]);
  const { rows, nested, compareGroups } = useMemo(() => {
    const nesting = nestChats(visibleSessions, places);
    // Newest first, a row stands where its newest chat would, so what it folds
    // away never sinks below "Show more" with it.
    const newest = (row: SessionSummary) => {
      const chat = nesting.nested.get(row.appSessionId)?.[0];
      return order === 'recent' && chat && chat.updatedAt > row.updatedAt ? chat : row;
    };
    const compareGroups = (a: SessionSummary, b: SessionSummary) =>
      compareRows(newest(a), newest(b));
    return { rows: nesting.rows.sort(compareGroups), nested: nesting.nested, compareGroups };
  }, [visibleSessions, places, order, compareRows]);
  const { pinnedSessions, chatSessions, workspaces } = useMemo(() => {
    if (view !== 'workspaces') return { pinnedSessions: [], chatSessions: [], workspaces: [] };
    const listed = new Set(rows);
    return {
      pinnedSessions: pinnedChats(rows, chatMetadata),
      chatSessions: rows.filter((m) => !m.cwd && !isChatPinned(chatMetadata[m.appSessionId])),
      workspaces: sections
        .map((ws) => ({
          ...ws,
          sessions: ws.sessions.filter((m) => listed.has(m)).sort(compareGroups),
        }))
        .filter((ws) => (!unreadOnly && filter === 'all') || ws.sessions.length > 0),
    };
  }, [view, rows, sections, chatMetadata, compareGroups, unreadOnly, filter]);

  const withNested = (row: SessionSummary) => [row, ...(nested.get(row.appSessionId) ?? [])];
  // The row a chat is on: its own, or the one it is nested under.
  const rowWith = (id: string | null) =>
    rows.find((row) => withNested(row).some((m) => m.appSessionId === id));
  const activeRowId = rowWith(state.activeAppSessionId)?.appSessionId ?? null;

  const handleSelectSession = useCallback(
    (appSessionId: string) => {
      dispatch({ type: 'SET_ACTIVE_SESSION', id: appSessionId });
      closeBotChat();
      // Opening a session from the unread-only view drops the filter: the
      // opened session is no longer unread, so keeping it would make the row
      // vanish from under the user.
      if (unreadOnly) setUnreadOnly(false);
      onNavigate?.();
    },
    [dispatch, unreadOnly, onNavigate],
  );
  const store = useStoreApi();
  // Opens the chat and puts the caret in its composer once the focused tile
  // shows it, as moving between tiles does.
  const handleReply = useCallback(
    (appSessionId: string) => {
      handleSelectSession(appSessionId);
      requestAnimationFrame(() => {
        const tileId = activeGrid(store.getState().tabStrip)?.focusedTileId;
        const tile = document.querySelector(
          tileId ? `[data-tile-id="${CSS.escape(tileId)}"]` : '[data-tile-id]',
        );
        tile?.querySelector<HTMLElement>('[role="textbox"][aria-label="Prompt"]')?.focus();
      });
    },
    [handleSelectSession, store],
  );
  const handleOpenInTab = useCallback(
    (appSessionId: string) => {
      dispatch({ type: 'OPEN_TAB', page: { kind: 'chat', appSessionId } });
      closeBotChat();
      if (unreadOnly) setUnreadOnly(false);
      onNavigate?.();
    },
    [dispatch, unreadOnly, onNavigate],
  );

  const rowActions = useSidebarRowActions(state.sessions, chatMetadata);
  const {
    rowMenu,
    renamingId,
    rowMenuSession,
    handleRowMenu,
    handleRenameCommit,
    handleRenameCancel,
    closeRowMenu,
    handleCopyMarkdown,
  } = rowActions;
  // The chat menu keeps its last target while it fades out after closing.
  const [menuTarget, setMenuTarget] = useState(rowMenu);
  if (rowMenu && rowMenu !== menuTarget) setMenuTarget(rowMenu);
  const [nestPickerOpen, setNestPickerOpen] = useState(false);
  const forkChat = useForkChat();
  const canMoveToMainList =
    rowMenuSession && !rows.includes(rowMenuSession) && canStandAlone(rowMenuSession, places);

  // Read through a ref so the callback identity never changes and the row
  // memo keeps skipping unrelated store updates.
  const activityRef = useRef(activity);
  activityRef.current = activity;
  const toggleSettled = useCallback((m: SessionSummary) => {
    const current = activityRef.current;
    if (current.statusFor(m) === 'settled') current.reopen(m);
    else current.settle(m);
  }, []);
  const forkNumberById = useMemo(
    () => forkNumbers(state.sessions, chatMetadata),
    [state.sessions, chatMetadata],
  );
  const rowPr = (link: ChatPullRequest | undefined, id: string) => {
    if (!link) return undefined;
    const autoFix = prWatchOn(state.prWatches, link.url)?.autoFix;
    return {
      watching: autoFix?.appSessionId === id && autoFix.status !== 'paused',
      kind: prKind(link),
      checks: link.checks ?? null,
      number: link.number,
    };
  };
  const workspaceContextForCwd = useSessionWorkspaceContexts(workspaceScopes);
  const needsYouCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of state.needsYou)
      counts.set(item.parentAppSessionId, (counts.get(item.parentAppSessionId) ?? 0) + 1);
    return counts;
  }, [state.needsYou]);
  const toggleNested = useCallback((appSessionId: string) => {
    activityRef.current.toggleUnfolded(appSessionId);
  }, []);
  const agentsWorking = (m: SessionSummary) => Boolean(state.agentsWorkingByParent[m.appSessionId]);
  const renderChat = (
    m: SessionSummary,
    nesting: Partial<
      Pick<
        SessionRowProps,
        | 'nested'
        | 'needsYouCount'
        | 'nestedCount'
        | 'nestedOpen'
        | 'foldedStatus'
        | 'onToggleNested'
      >
    > = {},
  ) => {
    const status = statusFor(m);
    const section = inbox ? sectionFor(m) : null;
    const twoLine = section === 'attention' || section === 'review' || section === 'working';
    const model = sessionModelDisplay(m, {
      models: state.models,
      providerStatuses: state.providerStatuses,
    });
    return (
      <SessionRow
        key={m.appSessionId}
        session={m}
        title={chatDisplayTitle(m, chatMetadata[m.appSessionId])}
        active={activeId === m.appSessionId}
        unread={isUnread(m)}
        running={sessionIsLive(m)}
        agentsWorking={agentsWorking(m)}
        activityStatus={status}
        modelLabel={model.modelLabel}
        modelReasoningEffort={model.reasoningEffort}
        modelUltracode={model.ultracode}
        workspace={workspaceContextForCwd(m.cwd)}
        inbox={inbox}
        detail={twoLine ? reasonFor(m, status) || ACTIVITY_LABELS[status] : undefined}
        actionable={section === 'attention' || section === 'review'}
        changes={changesFor(m)}
        // The PR view already names the PR in its group header.
        pr={
          view === 'pull-requests'
            ? undefined
            : rowPr(linkedPr(chatMetadata[m.appSessionId]), m.appSessionId)
        }
        design={isDesignChat(chatMetadata[m.appSessionId])}
        forkNumber={forkNumberById.get(m.appSessionId)}
        needsYouCount={needsYouCounts.get(m.appSessionId) ?? 0}
        attention={sessionAttention(
          m.appSessionId,
          state.pendingPermissions,
          state.pendingQuestions,
          state.pendingSecrets,
          sessionIsLive(m),
        )}
        {...nesting}
        renaming={renamingId === m.appSessionId}
        now={now}
        onSelect={handleSelectSession}
        onOpenInTab={handleOpenInTab}
        onMenu={handleRowMenu}
        onRenameCommit={handleRenameCommit}
        onRenameCancel={handleRenameCancel}
        onReply={handleReply}
        {...(inbox && canSettleSession(status) ? { onToggleSettled: toggleSettled } : {})}
      />
    );
  };
  const renderRow = (m: SessionSummary) => {
    const chats = nested.get(m.appSessionId);
    if (!chats) return renderChat(m);
    const open = unfolded.includes(m.appSessionId);
    // A folded row keeps the open chat in view, as "Show more" does.
    const folded = open ? [] : chats.filter((chat) => chat.appSessionId !== activeId);
    // The count of what waits on the user takes in the folded chats.
    const asking = folded.filter((chat) => {
      const status = statusFor(chat);
      return (
        (asksUser(status) || status === 'reports') &&
        !state.needsYou.some((item) => item.sourceAppSessionId === chat.appSessionId)
      );
    });
    const needsYouCount = [m, ...folded].reduce(
      (sum, chat) => sum + (needsYouCounts.get(chat.appSessionId) ?? 0),
      asking.length,
    );
    let foldedStatus: FoldedStatus | undefined;
    if (folded.some((chat) => statusFor(chat) === 'failed')) foldedStatus = 'failed';
    else if (folded.some((chat) => statusFor(chat) === 'working' || agentsWorking(chat)))
      foldedStatus = 'working';
    else if (folded.some(isUnread)) foldedStatus = 'unread';
    return (
      <Fragment key={m.appSessionId}>
        {renderChat(m, {
          nestedCount: chats.length,
          nestedOpen: open,
          needsYouCount,
          foldedStatus,
          onToggleNested: toggleNested,
        })}
        <div
          role="group"
          aria-label={`Nested under ${chatDisplayTitle(m, chatMetadata[m.appSessionId])}`}
        >
          {chats.map((chat) => (
            <Expand key={chat.appSessionId} open={!folded.includes(chat)}>
              {renderChat(chat, { nested: true })}
            </Expand>
          ))}
        </div>
      </Fragment>
    );
  };

  return (
    <aside
      data-testid="left-navigation"
      className="sidebar-frost flex h-full flex-col"
      onPointerEnter={preloadSessionContextMenu}
      onFocus={preloadSessionContextMenu}
    >
      {/* The window's top row, under the floating sidebar toggle. */}
      <div
        data-electron-drag-region
        className="window-strip flex items-center pr-3"
        style={{ paddingLeft: WINDOW_CONTROLS_END_PX }}
      >
        {/* At 16px each Silkscreen pixel is two CSS pixels, so the mark stays crisp
            and its capitals stand as tall as the row labels'. The face has no
            descenders, so it rises 1px to centre on the toggle and the bell. */}
        <span className="flex flex-1 -translate-y-px justify-center text-primary/90">
          <BrandMark size={16} />
        </span>
        <UnreadFilterButton
          unreadOnly={unreadOnly}
          unreadCount={unreadCount}
          onToggle={() => {
            setUnreadOnly((value) => !value);
          }}
        />
      </div>

      {/* Navigation rows sit at session-row scale so the sidebar reads as one
              list instead of a banner above it. */}
      <div className={`px-2 pt-2 short:pt-0.5 ${SECTION_GAP_BELOW}`}>
        {/* The plus overlays the row's trailing edge, like a session row's menu. */}
        <div className="relative">
          <Row icon={<SquarePen className="size-icon-md" />} label="New chat" onClick={newChat} />
          <Tooltip
            label="New chat without a workspace"
            className="absolute right-1.5 top-1/2 -translate-y-1/2"
          >
            <Button
              variant="ghost"
              size="sm"
              icon={ChatPlus}
              data-testid="new-workspaceless-chat"
              aria-label="New chat without a workspace"
              onClick={() => {
                startChat('');
              }}
              className="touch-target"
            />
          </Tooltip>
        </div>
        {/* Its place is kept, so the rows below stay put when it comes. */}
        <Suspense fallback={<Row icon={null} label="" aria-hidden="true" />}>
          <SidebarBotRow onOpen={onNavigate} />
        </Suspense>
        <Row
          icon={<Search className="size-icon-md" />}
          label="Search"
          meta={touch ? undefined : formatChord(searchShortcut)}
          aria-label="Search chats, messages, and PRs"
          onClick={() => {
            dispatch({ type: 'OPEN_SIDEBAR_SEARCH' });
            onNavigate?.();
          }}
        />
        <SidebarNavigation onNavigate={onNavigate} />
        <SidebarNewProject onNavigate={onNavigate} />
      </div>

      {/* Projects are a destination of their own, outside what the view
          options below filter; on a short window they scroll in their share. */}
      <div
        className={`scrollbar-while-scrolling max-h-projects shrink-0 overflow-y-auto pl-2 pr-0.5 [scrollbar-gutter:stable] empty:hidden short:max-h-projects-short ${SECTION_GAP_BELOW}`}
      >
        <SidebarProjects onNavigate={onNavigate} />
      </div>
      <SidebarCustomize
        preferences={preferences}
        unreadOnly={unreadOnly}
        unreadCount={unreadCount}
        onChange={activity.update}
        onMarkAllRead={markAllSessionsRead}
        inHeading={
          view === 'workspaces' && !unreadOnly && (filter === 'all' || workspaces.length > 0)
        }
        headingSlot={optionsSlot}
      />
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          // The bar's lane is always kept, so folding a long section away
          // never widens the rows; with the lane, both sides sit 8px in.
          // Frosted mode needs mask-image so rows dissolve into desktop vibrancy.
          className={`scrollbar-while-scrolling min-h-0 flex-1 overflow-y-auto pl-2 pr-0.5 [scrollbar-gutter:stable] ${
            translucentSidebar ? 'scroll-fade-y-end' : ''
          }`}
        >
          <div className={SECTION_GAP}>
            {unreadOnly && unreadCount === 0 && (
              <div className="px-3 pt-2 pb-1 text-caption text-muted">No unread sessions.</div>
            )}
            {view === 'workspaces' ? (
              <SidebarWorkspaceList
                key={preferences.limit}
                limit={preferences.limit}
                workspaces={workspaces}
                chatSessions={chatSessions}
                pinnedSessions={pinnedSessions}
                isFiltered={unreadOnly || filter !== 'all'}
                hideEmptyChats={state.mainView === 'project'}
                activeAppSessionId={activeRowId}
                renderRow={renderRow}
                isWorking={(row) =>
                  withNested(row).some((m) => sessionIsLive(m) || agentsWorking(m))
                }
                isUnread={(row) => withNested(row).some(isUnread)}
                optionsSlot={setOptionsSlot}
                onAddWorkspace={pickAndChat}
                onNewChat={startChat}
                onRemoveWorkspace={(cwd) => {
                  dispatch({ type: 'REMOVE_WORKSPACE', cwd });
                }}
                onReorderWorkspaces={(cwds) => {
                  dispatch({ type: 'REORDER_WORKSPACES', cwds });
                }}
              />
            ) : (
              <LazyBoundary
                key={view}
                error={
                  <p role="alert" className="px-3 py-2 text-body text-muted">
                    This view could not load. Reload the window to try again.
                  </p>
                }
              >
                {inbox ? (
                  <SidebarActivity
                    key={preferences.limit}
                    sessions={rows}
                    activeAppSessionId={activeRowId}
                    sectionFor={sectionFor}
                    renderRow={renderRow}
                    limit={preferences.limit}
                  />
                ) : (
                  <SidebarPullRequests
                    key={preferences.limit}
                    sessions={rows}
                    metadata={chatMetadata}
                    activeAppSessionId={activeRowId}
                    renderRow={renderRow}
                    limit={preferences.limit}
                  />
                )}
              </LazyBoundary>
            )}
          </div>
        </div>
        {!translucentSidebar && (
          <ScrollEdgeFade
            scrollRef={scrollRef}
            edges="bottom"
            color="var(--sidebar)"
            size="1.5rem"
          />
        )}
      </div>
      <SidebarFooter onNavigate={onNavigate} />

      {menuTarget && (
        <LazyBoundary
          onError={() => {
            closeRowMenu();
            toast.error('Chat actions could not load. Reload the window to try again.');
          }}
        >
          <SessionContextMenu
            // A fresh menu per row: one reopened on another row mid-fade would keep
            // the first row's placement and skip its entrance.
            key={menuTarget.appSessionId}
            open={rowMenu !== null}
            anchorRef={menuTarget.anchorRef}
            anchorPoint={menuTarget.anchorPoint}
            settled={rowMenuSession ? statusFor(rowMenuSession) === 'settled' : false}
            onToggleSettled={
              rowMenuSession && canSettleSession(statusFor(rowMenuSession))
                ? () => {
                    toggleSettled(rowMenuSession);
                  }
                : undefined
            }
            onNest={
              view === 'workspaces' && !isChatPinned(chatMetadata[menuTarget.appSessionId])
                ? () => {
                    setNestPickerOpen(true);
                  }
                : undefined
            }
            onMoveToMainList={
              canMoveToMainList
                ? () => {
                    organizeChat(menuTarget.appSessionId, { kind: 'nest', under: null });
                  }
                : undefined
            }
            pinned={isChatPinned(chatMetadata[menuTarget.appSessionId])}
            cwd={rowMenuSession?.cwd}
            {...(rowMenuSession
              ? {
                  provider: rowMenuSession.provider,
                  resumeSessionId: sessionResumeId(rowMenuSession),
                }
              : {})}
            providerSessionId={rowMenuSession?.providerSessionId}
            onOpenInTab={() => {
              handleOpenInTab(menuTarget.appSessionId);
            }}
            onRename={() => {
              rowActions.startRenaming(menuTarget.appSessionId);
            }}
            {...(rowMenuSession && !rowMenuSession.streaming
              ? {
                  onFork: () => {
                    forkChat(
                      rowMenuSession.appSessionId,
                      chatDisplayTitle(rowMenuSession, chatMetadata[rowMenuSession.appSessionId]),
                    );
                  },
                }
              : {})}
            onTogglePin={() => {
              organizeChat(menuTarget.appSessionId, {
                kind: isChatPinned(chatMetadata[menuTarget.appSessionId]) ? 'unpin' : 'pin',
              });
            }}
            onArchive={() => {
              organizeChat(menuTarget.appSessionId, { kind: 'archive' });
            }}
            onCopyMarkdown={() => {
              handleCopyMarkdown(menuTarget.appSessionId);
            }}
            onClose={closeRowMenu}
          />
          <Suspense fallback={null}>
            <NestChatPicker
              open={nestPickerOpen}
              anchorRef={menuTarget.anchorRef}
              anchorPoint={menuTarget.anchorPoint}
              appSessionId={menuTarget.appSessionId}
              workspaceFor={workspaceContextForCwd}
              onClose={() => {
                setNestPickerOpen(false);
              }}
            />
          </Suspense>
        </LazyBoundary>
      )}
    </aside>
  );
}
