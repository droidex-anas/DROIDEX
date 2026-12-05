import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlignLeft,
  Check,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns,
  Ellipsis,
  Eye,
  GitCommit,
  GitPullRequest,
  RefreshCw,
  WrapText,
  X,
} from '@droidex/icons';
import { Copy, PanelLeft } from '@droidex/icons';
import { Button } from '../ui/Button';
import { Popover } from '../ui/Popover';
import { Menu } from '../ui/Menu';
import { Row } from '../ui/Row';
import { DiffFileSection } from './DiffFileSection';
import { DetachedFocusPane, type DetachedFocus } from './DetachedFocusPane';
import { CommitSheet } from './CommitSheet';
import { CreatePrSheet } from './CreatePrSheet';
import { useReviewDiff } from '../../hooks/useReviewDiff';
import { useReviewFileDiffs } from '../../hooks/useReviewFileDiffs';
import { useGitEnvironment } from '../../hooks/useGitEnvironment';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { toast } from '../../lib/toast';
import { detectPullRequest } from '../../lib/github';
import { REVIEW_SCOPE_OPTIONS, reviewScopeLabel } from '../../lib/reviewScopes';
import { displayPath } from '../../lib/pathDisplay';
import { openReviewAt, planReviewFocus } from '../../lib/reviewFocus';
import { createReviewPreviewRequest } from '../../lib/reviewPreview';
import type { DiffFile } from '../../types/vcs';
import { FileTypeIcon } from '../FileTypeIcon';

function ScopeSelector() {
  const dispatch = useStoreDispatch();
  const reviewScope = useStoreSelector((state) => state.reviewScope);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
  };
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={() => {
          setOpen((v) => !v);
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`flex h-control-md select-none items-center gap-1.5 rounded-md px-2.5 text-label text-primary transition-colors duration-150 ease-out ${
          open ? 'bg-active' : 'bg-elevated hover:bg-active'
        }`}
      >
        <span className="truncate">{reviewScopeLabel(reviewScope)}</span>
        <ChevronDown
          aria-hidden="true"
          className={`size-icon-sm shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      <Menu
        open={open}
        onClose={close}
        anchorRef={anchorRef}
        label="Review scope"
        placement="bottom-start"
        width={240}
      >
        {REVIEW_SCOPE_OPTIONS.map((option) => (
          <Menu.Item
            key={option.scope}
            onSelect={() => {
              dispatch({ type: 'SET_REVIEW_SCOPE', scope: option.scope });
            }}
          >
            <span className="flex min-w-0 flex-1 flex-col py-0.5">
              <span className="truncate text-body text-primary">{option.label}</span>
              <span className="truncate text-caption text-muted">{option.hint}</span>
            </span>
            {option.scope === reviewScope && (
              <Check aria-hidden="true" className="size-icon-sm shrink-0 text-accent" />
            )}
          </Menu.Item>
        ))}
      </Menu>
    </>
  );
}

const VIEW_TOGGLE_ITEMS = [
  { mode: 'unified' as const, icon: AlignLeft, title: 'Unified' },
  { mode: 'split' as const, icon: Columns, title: 'Split' },
];

function ViewToggle() {
  const dispatch = useStoreDispatch();
  const diffView = useStoreSelector((state) => state.diffView);
  return (
    <div className="review-view-toggle flex items-center rounded-md bg-elevated p-0.5">
      {VIEW_TOGGLE_ITEMS.map(({ mode, icon: Icon, title }) => (
        <button
          key={mode}
          onClick={() => {
            dispatch({ type: 'SET_DIFF_VIEW', mode });
          }}
          title={title}
          aria-label={title}
          aria-pressed={diffView === mode}
          className={`rounded-sm p-1.5 transition-colors ${
            diffView === mode ? 'bg-active text-primary' : 'text-muted hover:text-primary'
          }`}
        >
          <Icon className="size-icon-sm" />
        </button>
      ))}
    </div>
  );
}

const FileRow = memo(function FileRow({
  file,
  cwd,
  selected,
  onSelect,
}: {
  file: DiffFile;
  cwd?: string;
  selected: boolean;
  onSelect: (path: string) => void;
}) {
  const display = displayPath(file.path, cwd);
  const slash = display.lastIndexOf('/');
  const dir = slash >= 0 ? display.slice(0, slash + 1) : '';
  const name = slash >= 0 ? display.slice(slash + 1) : display;
  return (
    <Row
      onClick={() => {
        onSelect(file.path);
      }}
      active={selected}
      title={file.path}
      icon={<FileTypeIcon filename={file.path} className="size-icon-sm" />}
      label={
        <>
          {dir && <span className="text-muted/70">{dir}</span>}
          <span className="text-primary">{name}</span>
        </>
      }
      trailing={
        <span className="shrink-0 text-caption tabular-nums">
          {file.additions > 0 && (
            <span style={{ color: 'var(--diff-add-fg)' }}>+{file.additions}</span>
          )}{' '}
          {file.deletions > 0 && (
            <span style={{ color: 'var(--diff-del-fg)' }}>-{file.deletions}</span>
          )}
        </span>
      }
    />
  );
});

// Below this many files a scope loads fully expanded (GitHub-style); larger
// changesets start collapsed so the view stays snappy and the user expands what
// they want to read.
const AUTO_EXPAND_MAX = 25;

// The file sidebar and diff-section column render at most this many rows at
// once; huge changesets (hundreds of files) otherwise mount thousands of DOM
// nodes and re-create them on every poll. "Show more" reveals the rest in
// increments, and jumpTo raises the limit when the target sits past it.
const FILE_RENDER_CAP = 100;

// When jumping to a file past the render cap, only raise the limit enough to
// include a small buffer after the target rather than FILE_RENDER_CAP more rows.
// This avoids mounting hundreds of preceding DOM nodes. A true fix would
// require windowing/virtualization; this is the bounded improvement.
const FILE_RENDER_JUMP_BUFFER = 20;

export function ReviewPanel({ cwd, onClose }: { cwd: string; onClose?: () => void }) {
  const dispatch = useStoreDispatch();
  const reviewState = useStoreSelector(
    (state) => ({
      appSessionId: state.activeAppSessionId ?? undefined,
      reviewScope: state.reviewScope,
      reviewFocusPath: state.reviewFocusPath,
      reviewFocusChange: state.reviewFocusChange,
      reviewFocusRequestId: state.reviewFocusRequestId,
      diffView: state.diffView,
    }),
    shallowEqual,
  );
  const [filesOpen, setFilesOpen] = useState(true);
  const [wrap, setWrap] = useState(false);
  const [hideWhitespace, setHideWhitespace] = useState(false);
  const [commitOpen, setCommitOpen] = useState(false);
  const [prOpen, setPrOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [activePath, setActivePath] = useState<string | null>(null);
  const [renderLimit, setRenderLimit] = useState(FILE_RENDER_CAP);
  const [narrow, setNarrow] = useState(false);
  const [compact, setCompact] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const narrowRef = useRef(false);
  const commitRef = useRef<HTMLButtonElement>(null);
  const prRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const seen = useRef<Set<string>>(new Set());
  // Last scope-fallback dispatched for the in-flight focus request, so a
  // re-run of the focus effect can't dispatch the same fallback twice.
  const focusFallbackRef = useRef<string | null>(null);
  // A focus request that no git scope could satisfy still opens something
  // useful: the change captured in the transcript, or the file on disk.
  const [previewRequest] = useState(createReviewPreviewRequest);
  const [detachedFocus, updateDetachedFocus] = useState<DetachedFocus | null>(null);
  const setDetachedFocus = useCallback(
    (focus: DetachedFocus | null) => {
      previewRequest.cancel();
      updateDetachedFocus(focus);
    },
    [previewRequest],
  );

  const git = useGitEnvironment(cwd, 'worktree');
  const reviewFileRoot = git.env?.worktreePath ?? null;

  // Resolve a path-only focus by reading the file from disk. Transcript paths
  // try the session cwd first because tool paths are cwd-relative; when that
  // file is absent, the worktree root covers prose paths written relative to
  // the repository. Review file rows carry their root explicitly.
  useEffect(() => {
    if (detachedFocus?.kind !== 'preview' || detachedFocus.content !== null) return;
    const path = detachedFocus.path;
    const root = detachedFocus.root ?? cwd;
    const fallbackRoot = detachedFocus.root ? undefined : detachedFocus.fallbackRoot;
    void previewRequest.load(
      root,
      path,
      (result) => {
        if ('error' in result) {
          setDetachedFocus(null);
          toast.error(result.error);
        } else {
          setDetachedFocus({
            kind: 'preview',
            path,
            root: detachedFocus.root ?? result.root,
            content: result.preview,
          });
        }
      },
      fallbackRoot,
    );
    return () => {
      previewRequest.cancel();
    };
  }, [cwd, detachedFocus, previewRequest, setDetachedFocus]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const observer = new ResizeObserver(([entry]) => {
      const next = entry.contentRect.width <= 700;
      if (next && !narrowRef.current) setFilesOpen(false);
      narrowRef.current = next;
      setNarrow(next);
      setCompact(entry.contentRect.width <= 540);
    });
    observer.observe(root);
    return () => {
      observer.disconnect();
    };
  }, []);

  const appSessionId = reviewState.appSessionId;
  const review = useReviewDiff(cwd, reviewState.reviewScope, true, appSessionId);
  const { entries: diffEntries, ensure } = useReviewFileDiffs(
    cwd,
    reviewState.reviewScope,
    hideWhitespace,
    review.fileVersions,
    appSessionId,
  );
  const isGitHub = !!git.env?.isGitHub;
  // The Review pane has no PR polling of its own, so without this flag the PR
  // button would stay live after a successful create and a second submit would
  // surface GitHub's raw "already exists" error. Reset when the branch changes,
  // where opening a new PR is legitimate again.
  const [prCreated, setPrCreated] = useState(false);
  // One-shot detection per cwd/branch: a branch may already have an open PR
  // from a previous session or another tool, in which case offering "Create PR"
  // would only surface GitHub's duplicate-PR error on submit. Only an OPEN PR
  // blocks the button: a merged or closed PR leaves the branch free to open a
  // subsequent one. The button stays hidden until detection settles so a fast
  // click can't race a pending lookup into that same duplicate-PR error.
  const [hasPr, setHasPr] = useState(false);
  const [prChecked, setPrChecked] = useState(false);
  const branch = git.env?.branch ?? null;
  useEffect(() => {
    setPrCreated(false);
    setHasPr(false);
    setPrChecked(false);
    if (!isGitHub || !branch) return;
    let stale = false;
    void detectPullRequest(cwd, branch).then((res) => {
      if (stale) return;
      // Settle on failure too so a gh hiccup can't hide the button forever.
      setPrChecked(true);
      if (res.ok && res.pr?.state.toLowerCase() === 'open') {
        setHasPr(true);
        // If the create form was already open when an existing PR turned up,
        // close it rather than leaving a submit that is guaranteed to fail.
        setPrOpen(false);
      }
    });
    return () => {
      stale = true;
    };
  }, [cwd, branch, isGitHub]);
  useEffect(() => {
    setRenderLimit(FILE_RENDER_CAP);
    setDetachedFocus(null);
  }, [cwd, reviewState.reviewScope, setDetachedFocus]);
  const { totalAdd, totalDel } = useMemo(
    () => ({
      totalAdd: review.files.reduce((sum, f) => sum + f.additions, 0),
      totalDel: review.files.reduce((sum, f) => sum + f.deletions, 0),
    }),
    [review.files],
  );
  const allExpanded = review.files.length > 0 && review.files.every((f) => expanded.has(f.path));

  const filesRef = useRef(review.files);
  filesRef.current = review.files;

  // Reconcile the expanded set with the current file list: keep choices for
  // files that still exist, auto-expand newly seen files (small changesets
  // only), and forget files that vanished. Keyed on the content signature so an
  // idle poll returning the same list is a no-op.
  useEffect(() => {
    const paths = filesRef.current.map((f) => f.path);
    const present = new Set(paths);
    // Capture before mutating: the setExpanded updater runs on the next render,
    // after `seen.current = present` below, so reading the ref inside it would
    // always report every path as seen and never auto-expand anything.
    const prevSeen = seen.current;
    setExpanded((cur) => {
      const next = new Set<string>();
      for (const p of cur) if (present.has(p)) next.add(p);
      if (paths.length <= AUTO_EXPAND_MAX) {
        for (const p of paths) if (!prevSeen.has(p)) next.add(p);
      }
      return next;
    });
    seen.current = present;
    setActivePath((cur) => (cur && present.has(cur) ? cur : (paths[0] ?? null)));
  }, [review.signature]);

  // After a scope/worktree change resets the render limit, raise it if the
  // active file sits past the cap so its selection stays visible.
  useEffect(() => {
    if (!activePath) return;
    const idx = filesRef.current.findIndex((f) => f.path === activePath);
    if (idx >= 0) setRenderLimit((cur) => (idx < cur ? cur : idx + FILE_RENDER_JUMP_BUFFER));
  }, [activePath, review.signature]);

  // Revalidate visible sections and the active file used by Copy patch.
  useEffect(() => {
    const visible = new Set(review.files.slice(0, renderLimit).map((f) => f.path));
    expanded.forEach((p) => {
      if (visible.has(p)) ensure(p);
    });
    if (activePath) ensure(activePath);
  }, [expanded, activePath, review.signature, ensure, review.files, renderLimit]);

  const afterAction = () => {
    git.refresh();
    review.refresh();
  };

  const registerSection = useCallback((path: string, el: HTMLDivElement | null) => {
    if (el) sectionRefs.current.set(path, el);
    else sectionRefs.current.delete(path);
  }, []);

  const toggle = useCallback((path: string) => {
    setActivePath(path);
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const toggleAll = () => {
    setExpanded(allExpanded ? new Set() : new Set(review.files.map((f) => f.path)));
  };

  const previewFile = useCallback(
    (path: string) => {
      if (!reviewFileRoot) return;
      setDetachedFocus({ kind: 'preview', path, root: reviewFileRoot, content: null });
    },
    [reviewFileRoot, setDetachedFocus],
  );

  const jumpTo = useCallback(
    (path: string) => {
      setActivePath(path);
      setDetachedFocus(null);
      if (narrowRef.current) setFilesOpen(false);
      const idx = filesRef.current.findIndex((f) => f.path === path);
      if (idx >= 0) setRenderLimit((cur) => (idx < cur ? cur : idx + FILE_RENDER_JUMP_BUFFER));
      setExpanded((cur) => (cur.has(path) ? cur : new Set(cur).add(path)));
      // Two frames: the first lets React commit a raised render limit so the
      // target section exists before scrollIntoView runs.
      requestAnimationFrame(() =>
        requestAnimationFrame(() =>
          sectionRefs.current.get(path)?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
        ),
      );
    },
    [setDetachedFocus],
  );

  // Honor a focus request (e.g. a per-turn changes summary clicked in chat).
  // Captured transcript edits open exactly as clicked; path-only requests
  // search Git scopes before opening a file preview.
  useEffect(() => {
    const plan = planReviewFocus({
      focusPath: reviewState.reviewFocusPath,
      focusChange: reviewState.reviewFocusChange,
      files: review.files,
      loadingList: review.loadingList,
      cwd,
      currentScope: reviewState.reviewScope,
      requestId: reviewState.reviewFocusRequestId,
      alreadyTriedKey: focusFallbackRef.current,
    });
    switch (plan.kind) {
      case 'idle':
        focusFallbackRef.current = null;
        return;
      case 'wait':
        setDetachedFocus(null);
        return;
      case 'jump':
        focusFallbackRef.current = null;
        jumpTo(plan.path);
        dispatch({ type: 'CLEAR_REVIEW_FOCUS' });
        return;
      case 'advance':
        setDetachedFocus(null);
        focusFallbackRef.current = plan.attemptKey;
        dispatch(openReviewAt(plan.path, undefined, plan.scope));
        return;
      case 'detached': {
        focusFallbackRef.current = null;
        const focus =
          plan.focus.kind === 'preview' && !plan.focus.root && reviewFileRoot
            ? { ...plan.focus, fallbackRoot: reviewFileRoot }
            : plan.focus;
        setDetachedFocus(focus);
        dispatch({ type: 'CLEAR_REVIEW_FOCUS' });
        return;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the focus plan is keyed by the listed review snapshot fields
  }, [
    cwd,
    reviewState.reviewFocusChange,
    reviewState.reviewFocusPath,
    reviewState.reviewFocusRequestId,
    reviewState.reviewScope,
    reviewFileRoot,
    review.signature,
    review.loadingList,
  ]);

  const copyPatch = () => {
    // at()/the explicit undefined branch keep the empty-list and
    // not-yet-loaded cases typed honestly (index lookups claim always-present).
    const path = activePath ?? review.files.at(0)?.path ?? null;
    const entry = path ? diffEntries[path] : undefined;
    const diff = entry?.diff ?? '';
    if (!diff) {
      toast.info('Open a file to copy its diff');
      return;
    }
    void navigator.clipboard
      .writeText(diff)
      .then(() => toast.success('Diff copied'))
      .catch(() => toast.error('Could not copy'));
  };

  return (
    <div ref={rootRef} className="review-pane flex h-full flex-col bg-bg">
      <div className="flex h-9 shrink-0 items-center gap-1.5 bg-surface px-2">
        <ScopeSelector />
        <div className="flex-1" />
        <Button
          ref={commitRef}
          variant="ghost"
          size="sm"
          icon={GitCommit}
          labelClassName="review-toolbar-label"
          title="Commit changes"
          aria-pressed={commitOpen}
          onClick={() => {
            setCommitOpen((v) => !v);
          }}
        >
          Commit
        </Button>
        {isGitHub && prChecked && !prCreated && !hasPr && (
          <Button
            ref={prRef}
            variant="ghost"
            size="sm"
            icon={GitPullRequest}
            labelClassName="review-toolbar-label"
            title="Open a pull request"
            aria-pressed={prOpen}
            onClick={() => {
              setPrOpen((v) => !v);
            }}
          >
            PR
          </Button>
        )}
        <ViewToggle />
        <Button
          variant="ghost"
          size="sm"
          icon={allExpanded ? ChevronsDownUp : ChevronsUpDown}
          title={allExpanded ? 'Collapse all files' : 'Expand all files'}
          aria-label={allExpanded ? 'Collapse all files' : 'Expand all files'}
          onClick={toggleAll}
        />
        <Button
          variant="ghost"
          size="sm"
          icon={PanelLeft}
          title={filesOpen ? 'Hide file list' : 'Show file list'}
          aria-label={filesOpen ? 'Hide file list' : 'Show file list'}
          aria-pressed={!filesOpen}
          onClick={() => {
            setFilesOpen((v) => !v);
          }}
        />
        <Button
          ref={moreRef}
          variant="ghost"
          size="sm"
          icon={Ellipsis}
          title="More options"
          aria-label="More options"
          aria-pressed={moreOpen}
          aria-haspopup="menu"
          onClick={() => {
            setMoreOpen((v) => !v);
          }}
        />
        {onClose && (
          <button
            onClick={() => {
              setDetachedFocus(null);
              onClose();
            }}
            title="Close review"
            aria-label="Close review"
            className="rounded-sm p-1.5 text-muted transition-colors hover:bg-elevated hover:text-primary"
          >
            <X className="size-icon-md" />
          </button>
        )}

        <Popover
          open={commitOpen}
          onClose={() => {
            setCommitOpen(false);
          }}
          anchorRef={commitRef}
          placement="bottom-end"
          label="Commit changes"
          width={320}
        >
          <CommitSheet
            cwd={cwd}
            onDone={() => {
              setCommitOpen(false);
              afterAction();
            }}
          />
        </Popover>
        <Popover
          open={prOpen}
          onClose={() => {
            setPrOpen(false);
          }}
          anchorRef={prRef}
          placement="bottom-end"
          label="Create pull request"
          width={340}
        >
          <CreatePrSheet
            cwd={cwd}
            env={git.env}
            branches={git.branches}
            onCreated={() => {
              setPrCreated(true);
            }}
            onDone={() => {
              setPrOpen(false);
              afterAction();
            }}
          />
        </Popover>
        <Menu
          open={moreOpen}
          onClose={() => {
            setMoreOpen(false);
          }}
          anchorRef={moreRef}
          placement="bottom-end"
          label="Review options"
          width={224}
        >
          <Menu.Item
            icon={RefreshCw}
            onSelect={() => {
              review.refresh();
            }}
          >
            <span className="flex-1 truncate">Refresh</span>
          </Menu.Item>
          <Menu.Item
            icon={WrapText}
            onSelect={() => {
              setWrap((v) => !v);
            }}
          >
            <span className="flex-1 truncate">Word wrap</span>
            {wrap && <Check aria-hidden="true" className="size-icon-sm text-accent" />}
          </Menu.Item>
          <Menu.Item
            icon={Eye}
            onSelect={() => {
              setHideWhitespace((v) => !v);
            }}
          >
            <span className="flex-1 truncate">Hide whitespace</span>
            {hideWhitespace && <Check aria-hidden="true" className="size-icon-sm text-accent" />}
          </Menu.Item>
          <Menu.Item
            icon={Copy}
            onSelect={() => {
              copyPatch();
            }}
          >
            <span className="flex-1 truncate">Copy patch</span>
          </Menu.Item>
        </Menu>
      </div>

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <AnimatePresence initial={false}>
          {filesOpen && narrow && (
            <motion.button
              type="button"
              aria-label="Close changed files"
              className="absolute inset-0 z-20 bg-bg/60"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              onClick={() => {
                setFilesOpen(false);
              }}
            />
          )}
          {filesOpen && (
            <motion.nav
              aria-label="Changed files"
              className="review-file-sidebar flex shrink-0 flex-col bg-surface"
              initial={{ opacity: 0, x: -12 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -12 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            >
              <div className="flex items-center justify-between px-3 py-1.5 text-caption tabular-nums text-muted">
                <span>
                  {review.files.length} file{review.files.length === 1 ? '' : 's'}
                </span>
                <span className="tabular-nums">
                  <span style={{ color: 'var(--diff-add-fg)' }}>+{totalAdd}</span>{' '}
                  <span style={{ color: 'var(--diff-del-fg)' }}>-{totalDel}</span>
                </span>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
                {review.files.length === 0 ? (
                  review.loadingList ? (
                    <div
                      role="status"
                      aria-label="Loading changed files"
                      className="skeleton-delayed space-y-1 py-1"
                    >
                      {(['70%', '54%', '82%', '62%', '48%'] as const).map((width, index) => (
                        <div key={index} className="flex h-8 items-center gap-2 px-2.5">
                          <div className="skeleton-block size-4 shrink-0" aria-hidden="true" />
                          <div className="min-w-0 flex-1">
                            <div
                              className="skeleton-block h-3"
                              style={{ width }}
                              aria-hidden="true"
                            />
                          </div>
                          <div className="skeleton-block h-2.5 w-8 shrink-0" aria-hidden="true" />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="px-3 py-3 text-body text-muted">No changes in this scope</div>
                  )
                ) : (
                  <>
                    {review.files.slice(0, renderLimit).map((file) => (
                      <FileRow
                        key={file.path}
                        file={file}
                        cwd={cwd}
                        selected={activePath === file.path}
                        onSelect={jumpTo}
                      />
                    ))}
                    {review.files.length > renderLimit && (
                      <button
                        onClick={() => {
                          setRenderLimit((cur) => cur + FILE_RENDER_CAP);
                        }}
                        className="w-full rounded-md px-3 py-2 text-left text-body tabular-nums text-accent transition-colors hover:bg-elevated"
                      >
                        Show {Math.min(FILE_RENDER_CAP, review.files.length - renderLimit)} more
                        files…
                      </button>
                    )}
                  </>
                )}
              </div>
            </motion.nav>
          )}
        </AnimatePresence>

        <div ref={scrollRef} className="review-diff-scroll min-h-0 min-w-0 flex-1">
          {detachedFocus ? (
            <DetachedFocusPane
              focus={detachedFocus}
              cwd={cwd}
              onClose={() => {
                setDetachedFocus(null);
              }}
            />
          ) : review.files.length === 0 ? (
            review.loadingList ? (
              <div
                role="status"
                aria-label="Loading changes"
                className="skeleton-delayed flex h-full flex-col"
              >
                <div className="flex h-9 shrink-0 items-center gap-2 bg-surface px-3">
                  <div className="skeleton-block size-4 shrink-0" aria-hidden="true" />
                  <div className="skeleton-block h-3 w-40" aria-hidden="true" />
                </div>
                <div className="space-y-2.5 p-4">
                  {(['62%', '84%', '74%', '46%', '78%', '58%'] as const).map((width, index) => (
                    <div key={index} className="flex items-center gap-3">
                      <div className="skeleton-block h-3 w-8 shrink-0" aria-hidden="true" />
                      <div className="skeleton-block h-3" style={{ width }} aria-hidden="true" />
                    </div>
                  ))}
                  <p className="skeleton-slow-note pt-3 text-caption text-muted">
                    Loading changes…
                  </p>
                </div>
              </div>
            ) : (
              <div className="flex h-full items-center justify-center text-body text-muted">
                No changes in this scope
              </div>
            )
          ) : (
            <>
              {review.files.slice(0, renderLimit).map((file) => (
                <DiffFileSection
                  key={file.path}
                  file={file}
                  cwd={cwd}
                  open={expanded.has(file.path)}
                  active={activePath === file.path}
                  entry={diffEntries[file.path]}
                  view={compact ? 'unified' : reviewState.diffView}
                  wrap={wrap}
                  previewRoot={reviewFileRoot ?? undefined}
                  previewGeneration={review.fileVersions.get(file.path)?.diskSignature}
                  onToggle={toggle}
                  onPreview={reviewFileRoot ? previewFile : undefined}
                  onSectionRef={registerSection}
                />
              ))}
              {review.files.length > renderLimit && (
                <button
                  onClick={() => {
                    setRenderLimit((cur) => cur + FILE_RENDER_CAP);
                  }}
                  className="w-full px-3 py-2.5 text-left text-body tabular-nums text-accent transition-colors hover:bg-elevated"
                >
                  Show {Math.min(FILE_RENDER_CAP, review.files.length - renderLimit)} more files…
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
