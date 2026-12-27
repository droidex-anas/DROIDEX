import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { RefreshCw, Search, X } from '@droidex/icons';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';

import { CountBadge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { Input } from '../../../components/ui/Field';
import { Tabs } from '../../../components/ui/SegmentedControl';
import { comparablePath } from '../../../lib/pathComparison';
import { workspaceName } from '../../../lib/workspaces';
import {
  boardPullRequests,
  collectRepoOptions,
  groupByWorkflowStatus,
  prRowKey,
  stepFocusedPrKey,
  type PrBoardState,
} from '../lib/prBoard';
import {
  attachInboxRepoErrors,
  ensureCurrentInboxGroup,
  filterPullRequests,
  groupInboxPullRequests,
  inboxGroupIsExpanded,
  inboxRepoPresentation,
  orderInboxGroups,
  prInboxEmptyCopy,
  type InboxPullRequest,
  type PrInboxTab,
} from '../lib/prInbox';
import type { InboxRepoError } from '../lib/prListState';
import { PrFilterMenu, RepoScopeMenu } from './PrBoardMenus';
import { PrInboxGroups } from './PrInboxGroups';
import { PageHeader } from '../../../components/ui/Page';

const TABS: { id: PrInboxTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'reviewing', label: 'Reviewing' },
  { id: 'authored', label: 'Authored' },
  { id: 'backlog', label: 'Backlog' },
];

const TAB_PANEL_ID = 'pull-request-filter-tabpanel';

function tabId(tab: PrInboxTab): string {
  return `pull-request-filter-${tab}-tab`;
}

function isOverlayOrInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(
    target.closest(
      'input, textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"]',
    ),
  );
}

function isControl(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest('button, a, [role="tab"]') !== null;
}

function keyStepDelta(key: string): 1 | -1 | null {
  if (key === 'j' || key === 'ArrowDown') return 1;
  if (key === 'k' || key === 'ArrowUp') return -1;
  return null;
}

interface BoardKeyOptions {
  flatVisible: readonly InboxPullRequest[];
  focusedKey: string | null;
  setFocusedKey: (key: string | null) => void;
  steppedFromRef: RefObject<EventTarget | null>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onSelect: (pr: InboxPullRequest) => void;
  onToggleBacklog: (pr: InboxPullRequest) => void;
}

function handleBoardKey(event: globalThis.KeyboardEvent, options: BoardKeyOptions) {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    options.searchInputRef.current?.focus();
    options.searchInputRef.current?.select();
    return;
  }
  if (event.metaKey || event.ctrlKey || event.altKey || isOverlayOrInput(event.target)) return;
  if (event.key === '/') {
    event.preventDefault();
    options.searchInputRef.current?.focus();
    return;
  }
  const delta = keyStepDelta(event.key);
  if (delta !== null) {
    const next = stepFocusedPrKey(options.flatVisible, options.focusedKey, delta);
    if (next) {
      event.preventDefault();
      options.setFocusedKey(next);
      options.steppedFromRef.current = event.target;
      document
        .querySelector(`[data-pr-row="${CSS.escape(next)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    }
    return;
  }
  const target = options.focusedKey
    ? options.flatVisible.find((item) => prRowKey(item) === options.focusedKey)
    : null;
  if (!target) return;
  if (event.key === 'Enter') {
    // Stepping leaves focus where it was, so Enter there still opens the
    // highlighted row; a control focused since then keeps its own Enter.
    if (isControl(event.target) && event.target !== options.steppedFromRef.current) return;
    event.preventDefault();
    options.onSelect(target);
  } else if (event.key === 'b') {
    event.preventDefault();
    options.onToggleBacklog(target);
  }
}

function useBoardKeyboard(options: BoardKeyOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      handleBoardKey(event, optionsRef.current);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);
}

function toggleSetMember(current: Set<string>, key: string): Set<string> {
  const next = new Set(current);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

export function PrInbox({
  prs,
  viewerLogin,
  repositoryCwds,
  currentCwd,
  selectedCwd,
  selectedNumber,
  loading,
  error,
  repoErrors,
  backlogIds,
  boardState,
  onBoardStateChange,
  scrollTopRef,
  onSelect,
  onRetry,
  onToggleBacklog,
}: {
  prs: InboxPullRequest[];
  viewerLogin: string | null;
  repositoryCwds: readonly string[];
  currentCwd: string | null;
  selectedCwd: string | null;
  selectedNumber: number | null;
  loading: boolean;
  error: string | null;
  repoErrors: InboxRepoError[];
  backlogIds: ReadonlySet<string>;
  boardState: PrBoardState;
  onBoardStateChange: (next: PrBoardState) => void;
  scrollTopRef?: RefObject<number>;
  onSelect: (pr: InboxPullRequest) => void;
  onRetry: () => void;
  onToggleBacklog: (pr: InboxPullRequest) => void;
}) {
  const reduceMotion = useReducedMotion() === true;
  const updateState = (patch: Partial<PrBoardState>) => {
    onBoardStateChange({ ...boardState, ...patch });
  };
  const { tab, query, quickFilter, sort, repoScope } = boardState;

  const [expandedOther, setExpandedOther] = useState<Set<string>>(() => new Set());
  const [collapsedStatuses, setCollapsedStatuses] = useState<Set<string>>(() => new Set());
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const steppedFromRef = useRef<EventTarget>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current && scrollTopRef && scrollTopRef.current > 0) {
      scrollRef.current.scrollTop = scrollTopRef.current;
    }
  }, [scrollTopRef]);

  const repoOptions = useMemo(
    () =>
      collectRepoOptions({
        repositoryCwds,
        queriedCwds: repoScope ? [repoScope] : repositoryCwds,
        prs,
        repoErrors,
      }),
    [repositoryCwds, repoScope, prs, repoErrors],
  );
  const scopedPrs = useMemo(
    () =>
      repoScope ? prs.filter((pr) => comparablePath(pr.cwd) === comparablePath(repoScope)) : prs,
    [prs, repoScope],
  );
  const visible = useMemo(
    () => boardPullRequests(prs, boardState, viewerLogin, backlogIds),
    [backlogIds, boardState, prs, viewerLogin],
  );
  const tabCounts = useMemo(() => {
    const counts = new Map<PrInboxTab, number>();
    for (const item of TABS) {
      counts.set(item.id, filterPullRequests(scopedPrs, item.id, viewerLogin, backlogIds).length);
    }
    return counts;
  }, [backlogIds, scopedPrs, viewerLogin]);

  const activeCurrentCwd = repoScope ?? currentCwd;
  const scopedRepoErrors = useMemo(
    () =>
      repoScope
        ? repoErrors.filter((item) => comparablePath(item.cwd) === comparablePath(repoScope))
        : repoErrors,
    [repoErrors, repoScope],
  );
  // A folder workspace is a supported kind, so scanning every workspace must
  // not present its lack of a git repository as a broken pull-request repo.
  // Selecting it explicitly still explains why nothing can load there.
  const { currentCwd: groupCurrentCwd, visibleRepoErrors } = useMemo(
    () =>
      inboxRepoPresentation({
        currentCwd: activeCurrentCwd,
        repoScope,
        repoErrors: scopedRepoErrors,
      }),
    [activeCurrentCwd, repoScope, scopedRepoErrors],
  );
  const groups = useMemo(
    () =>
      orderInboxGroups(
        ensureCurrentInboxGroup(
          attachInboxRepoErrors(groupInboxPullRequests(visible), visibleRepoErrors),
          groupCurrentCwd,
          groupCurrentCwd ? workspaceName(groupCurrentCwd) : '',
        ),
        groupCurrentCwd,
      ),
    [groupCurrentCwd, visibleRepoErrors, visible],
  );

  const flatVisible = useMemo(() => {
    const items: InboxPullRequest[] = [];
    for (const group of groups) {
      const expanded = inboxGroupIsExpanded({
        cwd: group.cwd,
        currentCwd: groupCurrentCwd,
        expandedOther,
        searching: query.trim().length > 0,
        selectedCwd,
      });
      if (!expanded) continue;
      for (const statusGroup of groupByWorkflowStatus(group.prs, viewerLogin, tab === 'backlog')) {
        if (collapsedStatuses.has(`${comparablePath(group.cwd)}:${statusGroup.id}`)) continue;
        items.push(...statusGroup.prs);
      }
    }
    return items;
  }, [
    groupCurrentCwd,
    collapsedStatuses,
    expandedOther,
    groups,
    query,
    selectedCwd,
    tab,
    viewerLogin,
  ]);

  useBoardKeyboard({
    flatVisible,
    focusedKey,
    setFocusedKey,
    steppedFromRef,
    searchInputRef,
    onSelect,
    onToggleBacklog,
  });

  const showSkeleton = loading && prs.length === 0;
  const multiRepo = repoScope == null && repositoryCwds.length > 1;
  const totalOpenCount = tabCounts.get('all') ?? 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Reserves the list's scrollbar on both sides, as a Page does, so the title
          stands where every other page's does. */}
      <div className="scrollbar-gutter-both shrink-0 overflow-hidden px-8 pt-3">
        <PageHeader
          title={
            <>
              Pull requests
              {totalOpenCount > 0 ? <CountBadge size="md">{totalOpenCount}</CountBadge> : null}
            </>
          }
          actions={
            <>
              <RepoScopeMenu
                repos={repoOptions}
                repoScope={repoScope}
                onSelect={(nextScope) => {
                  updateState({ repoScope: nextScope });
                }}
              />
              <Button
                variant="secondary"
                size="sm"
                icon={RefreshCw}
                loading={loading}
                onClick={onRetry}
                aria-label="Refresh"
              >
                Refresh
              </Button>
            </>
          }
        />

        <div className="-mt-3 flex flex-wrap items-center gap-2 pb-3">
          <Tabs
            size="md"
            label="Pull request filters"
            options={TABS.map((item) => {
              const count = tabCounts.get(item.id) ?? 0;
              return {
                value: item.id,
                label: item.label,
                trailing:
                  count > 0 ? (
                    <CountBadge
                      aria-hidden="true"
                      size="sm"
                      tone={tab === item.id ? 'active' : 'recessed'}
                    >
                      {count}
                    </CountBadge>
                  ) : null,
              };
            })}
            value={tab}
            tabId={tabId}
            panelId={TAB_PANEL_ID}
            onChange={(next) => {
              updateState({ tab: next });
            }}
          />

          <PrFilterMenu
            quickFilter={quickFilter}
            sort={sort}
            onQuickFilterChange={(next) => {
              updateState({ quickFilter: next });
            }}
            onSortChange={(next) => {
              updateState({ sort: next });
            }}
          />

          <div className="ml-auto w-64 max-w-full">
            <Input
              ref={searchInputRef}
              variant="compact"
              value={query}
              onChange={(event) => {
                updateState({ query: event.target.value });
              }}
              aria-label="Search pull requests"
              placeholder="Search pull requests…"
              leading={<Search className="mr-1.5 size-icon-sm" />}
              actions={
                query ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    title="Clear search"
                    onClick={() => {
                      updateState({ query: '' });
                    }}
                    className="flex size-control-sm items-center justify-center rounded-md text-muted transition-colors hover:bg-active hover:text-primary"
                  >
                    <X className="size-icon-sm" />
                  </button>
                ) : undefined
              }
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation();
                  if (query) updateState({ query: '' });
                  else searchInputRef.current?.blur();
                }
              }}
            />
          </div>
        </div>

        {error ? (
          <div className="flex shrink-0 items-center gap-2 pb-3 text-caption text-muted">
            <span className="min-w-0 flex-1">{error}</span>
            <Button variant="ghost" size="sm" onClick={onRetry}>
              Retry
            </Button>
          </div>
        ) : null}
      </div>

      <div
        ref={scrollRef}
        role="tabpanel"
        id={TAB_PANEL_ID}
        aria-labelledby={tabId(tab)}
        onScroll={(event) => {
          if (scrollTopRef) scrollTopRef.current = event.currentTarget.scrollTop;
        }}
        className="pr-workspace-scroll scrollbar-gutter-both scroll-fade-y-end min-h-0 flex-1 [container-type:inline-size] overflow-y-auto px-5 pb-8"
      >
        <AnimatePresence initial={false} mode="wait">
          <motion.div
            key={`${tab}:${quickFilter}:${repoScope ?? 'all'}`}
            initial={reduceMotion ? false : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
            transition={{ duration: reduceMotion ? 0 : 0.14, ease: [0.16, 1, 0.3, 1] }}
          >
            <PrInboxGroups
              loading={showSkeleton}
              error={error}
              emptyCopy={
                quickFilter !== 'all'
                  ? 'No pull requests match the active filter.'
                  : prInboxEmptyCopy(tab, query, multiRepo)
              }
              currentEmptyCopy={
                quickFilter !== 'all'
                  ? 'No pull requests match the active filter.'
                  : prInboxEmptyCopy(tab, query)
              }
              groups={groups}
              currentCwd={groupCurrentCwd}
              viewerLogin={viewerLogin}
              isBacklog={tab === 'backlog'}
              searching={query.trim().length > 0}
              expandedOther={expandedOther}
              collapsedStatuses={collapsedStatuses}
              onToggleOther={(cwd) => {
                setExpandedOther((current) => toggleSetMember(current, comparablePath(cwd)));
              }}
              onToggleStatus={(key) => {
                setCollapsedStatuses((current) => toggleSetMember(current, key));
              }}
              selectedCwd={selectedCwd}
              selectedNumber={selectedNumber}
              focusedKey={focusedKey}
              backlogIds={backlogIds}
              repoErrors={visibleRepoErrors}
              onSelect={onSelect}
              onToggleBacklog={onToggleBacklog}
            />
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
