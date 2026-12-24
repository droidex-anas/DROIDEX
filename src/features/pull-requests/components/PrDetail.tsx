import { GitPullRequest } from '@droidex/icons';
import { AutoFixPr } from '../../../components/AutoFixPr';
import { useStoreSelector } from '../../../hooks/useStore';
import { isChatHidden } from '../../../lib/chatMetadata';
import { prWatchOn } from '../../../lib/prWatches';
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';

import { DiffListSkeleton } from '../../../components/environment/DiffFileSection';
import { ChatGitHubRepoContext } from '../../../components/linkActions';
import { Button } from '../../../components/ui/Button';
import { EmptyState } from '../../../components/ui/EmptyState';
import { EASE_SMOOTH_OUT } from '../../../lib/motion';
import { openExternal } from '../../../lib/onboarding';
import type { PrComment, PullRequest } from '../../../types/vcs';
import type { PrLineAnnotation } from '../lib/prAnnotations';
import { usePullRequestDetail } from '../hooks/usePullRequestDetail';
import { isCubicRemembered, rememberCubic } from '../lib/cubicMemory';
import { CUBIC_REVIEW_MENTION, hasCubicActivity, repoKeyFromPrUrl } from '../lib/prReview';
import { PR_DETAIL_TABS, prDetailTabId, prDetailTabPanelId, type PrDetailTab } from '../lib/prTabs';
import { PrDiff } from './PrDiff';
import { PrSummary } from './PrSummary';
import { PrToolbar, type PrToolbarQueueNav } from './PrToolbar';

export function applyCommentPostSettlement(
  submitted: { cwd: string; number: number },
  current: { cwd: string; number: number },
  resultOk: boolean,
): { clearDraft: boolean; posting: false } | null {
  if (submitted.cwd !== current.cwd || submitted.number !== current.number) return null;
  return { clearDraft: resultOk, posting: false };
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
}

export function CodePane({
  diff,
  diffError,
  url,
  cwd,
  number,
  comments,
  compact,
  onRetry,
  onSendReview,
}: {
  diff: string | null;
  diffError: string | null;
  url: string | undefined;
  cwd: string;
  number: number;
  comments: PrComment[];
  compact: boolean;
  onRetry: () => void;
  // Null until the pull request loads: notes can be written, not sent yet.
  onSendReview: ((annotations: PrLineAnnotation[]) => void) | null;
}) {
  if (diffError) {
    return (
      <div className="flex h-full items-center justify-center px-8">
        <EmptyState
          icon={GitPullRequest}
          title="Couldn't load the changes"
          description={
            <>
              <span className="mb-1 block break-words">{diffError}</span>
              {/* GitHub refuses the largest diffs, which no retry changes. */}
              Try again{url && ', or read them '}
              {url && (
                <button
                  type="button"
                  className="inline-link text-link"
                  onClick={() => void openExternal(url)}
                >
                  on GitHub
                </button>
              )}
              .
            </>
          }
          className="max-w-md"
        >
          <Button onClick={onRetry}>Try again</Button>
        </EmptyState>
      </div>
    );
  }
  if (diff !== null) {
    return (
      <PrDiff
        // Notes being edited, folds and the tree filter all belong to one pull
        // request; a remount drops them in the same commit as the switch.
        key={`${cwd}#${String(number)}`}
        diff={diff}
        cwd={cwd}
        number={number}
        comments={comments}
        compact={compact}
        onSendReview={onSendReview}
      />
    );
  }
  return (
    // Clear of the row the diff's toolbar takes when it arrives.
    <div className="h-full pt-10">
      <DiffListSkeleton />
    </div>
  );
}

function handleDetailShortcut(
  event: KeyboardEvent,
  options: {
    compact: boolean;
    onBack?: () => void;
    queueNav?: PrToolbarQueueNav | null;
    onTab: (tab: PrDetailTab) => void;
  },
) {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
  if (isTypingTarget(event.target)) return;
  if (
    event.target instanceof HTMLElement &&
    event.target.closest('[role="menu"], [role="dialog"]')
  ) {
    return;
  }
  if (event.key === 'Escape' && options.onBack && !options.compact) {
    event.preventDefault();
    options.onBack();
    return;
  }
  if (event.key === '[' && options.queueNav?.onPrev) {
    event.preventDefault();
    options.queueNav.onPrev();
    return;
  }
  if (event.key === ']' && options.queueNav?.onNext) {
    event.preventDefault();
    options.queueNav.onNext();
    return;
  }
  if (event.target instanceof HTMLElement && !event.target.closest('[data-pr-detail-pane]')) {
    return;
  }
  const next = PR_DETAIL_TABS.find((item) => item.key === event.key);
  if (next) options.onTab(next.id);
}

function LinkedAutoFix({ pr: headerPr }: { pr: PullRequest }) {
  const linkedId = useStoreSelector((s) => {
    const watch = prWatchOn(s.prWatches, headerPr.url);
    // The chat already fixing it, before any other that knows it.
    if (watch?.autoFix) return watch.autoFix.appSessionId;
    const linked = (id: string) =>
      !isChatHidden(s.chatMetadata[id]) &&
      (Boolean(
        Object.hasOwn(s.chatMetadata, id) &&
        s.chatMetadata[id].pullRequests?.some((link) => link.url === headerPr.url),
      ) ||
        !!watch?.chats.includes(id));
    if (s.activeAppSessionId && linked(s.activeAppSessionId)) return s.activeAppSessionId;
    return s.sessionOrder.find(linked);
  });
  return linkedId ? <AutoFixPr surface="toolbar" appSessionId={linkedId} pr={headerPr} /> : null;
}
export function PrDetail({
  cwd,
  number,
  pr,
  compact = false,
  windowLead = null,
  onBack,
  queueNav,
  onOpenChat,
  onReviewWithDroid,
  onSendReview,
}: {
  cwd: string;
  number: number;
  pr: PullRequest | null;
  // The utility-pane layout: panel padding instead of page padding, a smaller
  // title, and the link actions fold into one overflow menu.
  compact?: boolean;
  /** Where the view reaches the window's edge, how far its bar starts in. */
  windowLead?: number | null;
  onBack?: () => void;
  queueNav?: PrToolbarQueueNav | null;
  onOpenChat: (pr: PullRequest) => void;
  onReviewWithDroid: (pr: PullRequest) => void;
  onSendReview: (pr: PullRequest, annotations: PrLineAnnotation[]) => void;
}) {
  const reduceMotion = useReducedMotion() === true;
  const [tab, setTab] = useState<PrDetailTab>('summary');
  const [draft, setDraft] = useState('');
  const [posting, setPosting] = useState(false);
  const [requestingReview, setRequestingReview] = useState(false);
  const identityRef = useRef({ cwd, number });
  identityRef.current = { cwd, number };
  const detail = usePullRequestDetail(cwd, number, {
    active: true,
    loadDiff: tab === 'changes',
  });
  const headerPr = detail.pr ?? pr;

  const repoKey = repoKeyFromPrUrl(headerPr?.url);
  const cubicActive = hasCubicActivity(detail.comments);

  useEffect(() => {
    setTab('summary');
    setDraft('');
    setPosting(false);
    setRequestingReview(false);
  }, [cwd, number]);

  // Cubic reviewing this repository once is proof it is installed, so the
  // invitation never returns for it.
  useEffect(() => {
    if (cubicActive) rememberCubic(repoKey);
  }, [cubicActive, repoKey]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      handleDetailShortcut(event, { compact, onBack, queueNav, onTab: setTab });
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [compact, onBack, queueNav]);

  const submit = () => {
    const body = draft.trim();
    if (!body) return;
    const submittedCwd = cwd;
    const submittedNumber = number;
    const submittedDraft = draft;
    setPosting(true);
    void detail.submitComment(body).then((result) => {
      const settlement = applyCommentPostSettlement(
        { cwd: submittedCwd, number: submittedNumber },
        identityRef.current,
        result.ok,
      );
      if (!settlement) return;
      // Text typed while the post was in flight is the next comment, not the
      // posted one, so only the submitted draft is cleared.
      if (settlement.clearDraft) {
        setDraft((current) => (current === submittedDraft ? '' : current));
      }
      setPosting(settlement.posting);
    });
  };

  const runCubicReview = () => {
    const submittedCwd = cwd;
    const submittedNumber = number;
    setRequestingReview(true);
    void detail.submitComment(CUBIC_REVIEW_MENTION, 'Cubic review requested').then(() => {
      if (
        identityRef.current.cwd !== submittedCwd ||
        identityRef.current.number !== submittedNumber
      )
        return;
      setRequestingReview(false);
    });
  };

  const composer = {
    draft,
    posting,
    onDraftChange: setDraft,
    onSubmit: submit,
  };

  return (
    <div data-pr-detail-pane className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <PrToolbar
        autoFix={headerPr?.state.toUpperCase() === 'OPEN' ? <LinkedAutoFix pr={headerPr} /> : null}
        tab={tab}
        pr={headerPr}
        compact={compact}
        loading={detail.loading}
        repositoryKey={cwd}
        cubicInstalled={cubicActive || isCubicRemembered(repoKey)}
        requestingReview={requestingReview}
        merging={detail.merging}
        windowLead={windowLead}
        onBack={onBack}
        queueNav={queueNav}
        onTabChange={setTab}
        onRefresh={detail.refresh}
        onOpenChat={onOpenChat}
        onRunCubicReview={runCubicReview}
        onReviewWithDroid={onReviewWithDroid}
        onMerge={(method) => detail.merge(method).then((result) => result.ok)}
      />
      <div className="min-h-0 flex-1 overflow-hidden">
        {/* A `#12` in this pull request's text means its own repository, not the chat's. */}
        <ChatGitHubRepoContext.Provider value={repoKey}>
          <AnimatePresence initial={false} mode="wait">
            <motion.div
              key={tab}
              role="tabpanel"
              id={prDetailTabPanelId(tab)}
              aria-labelledby={prDetailTabId(tab)}
              initial={reduceMotion ? false : { opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
              transition={{ duration: reduceMotion ? 0 : 0.14, ease: EASE_SMOOTH_OUT }}
              className="h-full min-h-0"
            >
              {tab === 'summary' ? (
                <PrSummary
                  // Section folds are per pull request, so the sections are rebuilt
                  // rather than carried over to the next one.
                  key={`${cwd}#${String(number)}`}
                  pr={headerPr}
                  number={number}
                  body={detail.body}
                  loaded={detail.loaded}
                  loading={detail.loading}
                  metaError={detail.metaError}
                  checks={detail.checks}
                  checksError={detail.checksError}
                  comments={detail.comments}
                  commentsError={detail.commentsError}
                  commits={detail.commits}
                  compact={compact}
                  {...composer}
                />
              ) : (
                <CodePane
                  diff={detail.diff}
                  diffError={detail.diffError}
                  url={headerPr?.url}
                  cwd={cwd}
                  number={number}
                  comments={detail.comments}
                  compact={compact}
                  onRetry={detail.refresh}
                  onSendReview={
                    headerPr
                      ? (annotations) => {
                          onSendReview(headerPr, annotations);
                        }
                      : null
                  }
                />
              )}
            </motion.div>
          </AnimatePresence>
        </ChatGitHubRepoContext.Provider>
      </div>
    </div>
  );
}
