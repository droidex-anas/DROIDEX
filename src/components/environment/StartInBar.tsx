import { lazy, useRef, useState } from 'react';
import { Check, FolderGit, FolderPlus } from '@droidex/icons';
import { Button } from '../ui/Button';
import { Popover } from '../ui/Popover';
import { LazyBoundary } from '../ui/LazyBoundary';
import { WorktreeIcon } from '../icons/WorktreeIcon';
import { LocalGlyph } from './StartLocationGlyph';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { useGitEnvironment } from '../../hooks/useGitEnvironment';
import { pickDirectory } from '../../lib/desktop';
import { worktreeName } from '../../lib/git';
import { toast } from '../../lib/toast';
import { resolveMainCheckout, type ChatExecutionMode } from '../../lib/chatWorkspace';
import { workspaceName } from '../../lib/workspaces';

// The pointer is the highlight in these popover lists: elevated on light,
// active on dark, where the raised layer already is the elevated rung.
const ITEM_HOVER = 'hover:bg-elevated dark:hover:bg-active';

const loadStartLocationMenu = async () => {
  const module = await import('./StartLocationMenu');
  return { default: module.StartLocationMenu };
};
const loadStartBranchMenu = async () => {
  const module = await import('./StartBranchMenu');
  return { default: module.StartBranchMenu };
};
const LazyStartLocationMenu = lazy(loadStartLocationMenu);
const LazyStartBranchMenu = lazy(loadStartBranchMenu);

// Intent warming must not surface a rejection outside React; a real render
// invokes the loader again so the same cached chunk failure reaches LazyBoundary.
function warmStartLocationMenu() {
  void loadStartLocationMenu().catch(() => undefined);
}

function warmStartBranchMenu() {
  void loadStartBranchMenu().catch(() => undefined);
}

function StartMenuLoading({ label }: { label: string }) {
  return (
    <div role="status" aria-label={`Loading ${label}`} className="h-40 space-y-2.5 p-3">
      <div className="skeleton-block h-3" style={{ width: '44%' }} />
      <div className="skeleton-block h-3" style={{ width: '82%' }} />
      <div className="skeleton-block h-3" style={{ width: '64%' }} />
      <div className="skeleton-block h-3" style={{ width: '74%' }} />
    </div>
  );
}

// Custom composer-bar glyph (16x16, currentColor) for the branch pill.
function BranchGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <circle cx="5" cy="11" r="2" />
      <circle cx="11" cy="5" r="2" />
      <path d="M5 9V5.5A1.5 1.5 0 0 1 6.5 4H9" />
    </svg>
  );
}

/** Where a conversation will start, as the bar reads and writes it. */
export interface StartInSelection {
  cwd: string;
  executionMode: ChatExecutionMode;
  branch?: string;
}

// The composer's "Start in" controls: pick the repository, choose an isolated
// worktree or the local checkout, and select the starting ref. It drives the
// composer's own draft by default; a caller with a draft of its own, such as the
// new-project form, passes it in and gets the same controls over it.
export function StartInBar({
  value,
  onChange,
}: {
  value?: StartInSelection;
  onChange?: (next: StartInSelection) => void;
} = {}) {
  const dispatch = useStoreDispatch();
  const state = useStoreSelector(
    (current) => ({
      draftChat: current.draftChat,
      workspaceCwds: current.workspaceCwds,
    }),
    shallowEqual,
  );
  const draft = value ?? state.draftChat;
  const cwd = draft?.cwd ?? '';
  // 'uncommitted' so the branch-switch warning counts only working-tree changes
  // that a checkout would carry over, not committed work, which stays put.
  const { env, branches, worktrees, diffStat, refresh } = useGitEnvironment(cwd, 'uncommitted');

  const [repoOpen, setRepoOpen] = useState(false);
  const [locOpen, setLocOpen] = useState(false);
  const [branchOpen, setBranchOpen] = useState(false);
  const [branchPopoverLabelOverride, setBranchPopoverLabelOverride] = useState<string | null>(null);
  const repoRef = useRef<HTMLButtonElement>(null);
  const locRef = useRef<HTMLButtonElement>(null);
  const branchRef = useRef<HTMLButtonElement>(null);

  if (!draft) return null;

  const mainCheckout = env ? resolveMainCheckout(env, worktrees) : null;
  const repoRoot = mainCheckout?.path ?? env?.repoRoot ?? cwd;
  const isRepo = !!env?.isRepo;
  const base =
    draft.branch ?? env?.defaultRef ?? env?.branch ?? env?.head ?? env?.defaultBranch ?? 'main';
  const localWorktrees = worktrees.filter((w) => !w.bare && w.path);
  // Match on the resolved worktree root, not the raw draft cwd, so a chat whose
  // cwd is a subdirectory of a worktree still maps to that worktree.
  const currentWtPath = env?.worktreePath ?? cwd;
  const currentWt = localWorktrees.find((w) => w.path === currentWtPath && w.path !== repoRoot);
  const createsWorktree = draft.executionMode !== 'local';
  const branchBasePopoverLabel = createsWorktree ? 'Choose worktree base' : 'Choose local branch';
  const branchPopoverLabel = branchPopoverLabelOverride ?? branchBasePopoverLabel;
  const branchLabel = createsWorktree ? base : (draft.branch ?? env?.branch ?? 'detached');
  let workLocationLabel = 'Local';
  if (draft.executionMode === 'worktree') workLocationLabel = 'Temporary worktree';
  else if (draft.executionMode === 'persistent-worktree') workLocationLabel = 'Persistent worktree';
  else if (currentWt) workLocationLabel = worktreeName(currentWt);

  const closeBranchMenu = () => {
    setBranchPopoverLabelOverride(null);
    setBranchOpen(false);
  };

  const startIn = (
    path: string,
    branch?: string,
    executionMode: ChatExecutionMode = 'worktree',
  ) => {
    if (onChange) {
      onChange({ cwd: path, executionMode, ...(branch ? { branch } : {}) });
      return;
    }
    // Moving the draft keeps what it starts, a chat or a project.
    dispatch({
      type: 'SET_DRAFT_WORKSPACE',
      cwd: path,
      executionMode,
      branch,
    });
  };

  const openFolder = async () => {
    setRepoOpen(false);
    const dir = await pickDirectory();
    if (dir) {
      dispatch({ type: 'ADD_WORKSPACE', cwd: dir });
      startIn(dir);
    }
  };

  // A draft with no folder yet, such as a project started from nowhere in
  // particular, offers only the way to choose one.
  if (!cwd)
    return (
      <div className="flex min-w-0 items-center gap-4 overflow-hidden">
        <Button
          variant="ghost"
          size="sm"
          icon={<FolderPlus className="size-icon-sm" />}
          labelClassName="max-w-36"
          shrinkable
          title="Project: Open folder…"
          aria-label="Project: Open folder…"
          onClick={() => void openFolder()}
        >
          Open folder…
        </Button>
      </div>
    );

  return (
    <div className="flex min-w-0 items-center gap-4 overflow-hidden">
      <Button
        ref={repoRef}
        variant="ghost"
        size="sm"
        icon={<FolderGit className="size-icon-sm" />}
        labelClassName="max-w-36"
        shrinkable
        title={`Project: ${workspaceName(repoRoot)}`}
        aria-label={`Project: ${workspaceName(repoRoot)}`}
        aria-expanded={repoOpen}
        aria-haspopup="dialog"
        onClick={() => {
          setLocOpen(false);
          setBranchOpen(false);
          setRepoOpen((v) => !v);
        }}
      >
        {workspaceName(repoRoot)}
      </Button>
      <Popover
        open={repoOpen}
        onClose={() => {
          setRepoOpen(false);
        }}
        anchorRef={repoRef}
        label="Projects"
        placement="bottom-start"
        width={264}
      >
        <div className="max-h-64 overflow-y-auto py-1">
          {state.workspaceCwds.map((path) => (
            <button
              key={path}
              onClick={() => {
                startIn(path);
                setRepoOpen(false);
              }}
              aria-pressed={path === repoRoot}
              className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors ${ITEM_HOVER}`}
            >
              <FolderGit className="size-icon-sm shrink-0 text-muted" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body text-primary">{workspaceName(path)}</span>
                <span className="block truncate text-caption text-muted">{path}</span>
              </span>
              {path === repoRoot && (
                <Check aria-hidden="true" className="size-icon-sm shrink-0 text-accent" />
              )}
            </button>
          ))}
        </div>
        <div className="bg-bg/40 p-1.5">
          <button
            onClick={() => {
              void openFolder();
            }}
            className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-body text-primary transition-colors ${ITEM_HOVER}`}
          >
            <FolderPlus className="size-icon-sm shrink-0 text-muted" />
            Open folder…
          </button>
        </div>
      </Popover>

      {isRepo && (
        <>
          <Button
            ref={locRef}
            variant="ghost"
            size="sm"
            icon={
              createsWorktree ? (
                <WorktreeIcon className="size-icon-sm" />
              ) : (
                <LocalGlyph className="size-icon-sm" />
              )
            }
            labelClassName="max-w-36"
            shrinkable
            title={`Work in: ${workLocationLabel}`}
            aria-label={`Work in: ${workLocationLabel}`}
            aria-expanded={locOpen}
            aria-haspopup="dialog"
            onPointerEnter={warmStartLocationMenu}
            onPointerDown={warmStartLocationMenu}
            onFocus={warmStartLocationMenu}
            onClick={() => {
              warmStartLocationMenu();
              setRepoOpen(false);
              closeBranchMenu();
              setLocOpen((v) => !v);
            }}
          >
            {workLocationLabel}
          </Button>
          <Popover
            open={locOpen}
            onClose={() => {
              setLocOpen(false);
            }}
            anchorRef={locRef}
            label="Worktrees"
            placement="bottom-start"
            width={280}
          >
            <LazyBoundary
              loading={<StartMenuLoading label="Worktrees" />}
              onError={() => {
                setLocOpen(false);
                toast.error('The worktree menu could not be loaded. Reload the window to retry.');
              }}
            >
              <LazyStartLocationMenu
                onClose={() => {
                  setLocOpen(false);
                }}
                mainCheckout={mainCheckout}
                worktrees={localWorktrees.filter((w) => w.path !== repoRoot)}
                currentPath={currentWtPath}
                executionMode={draft.executionMode}
                onTemporaryWorktree={() => {
                  startIn(
                    repoRoot,
                    draft.branch ?? env.defaultRef ?? env.branch ?? undefined,
                    'worktree',
                  );
                }}
                onPersistentWorktree={() => {
                  startIn(
                    repoRoot,
                    draft.branch ?? env.defaultRef ?? env.branch ?? undefined,
                    'persistent-worktree',
                  );
                }}
                onStartIn={startIn}
                onOpenSettings={() => {
                  dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'Worktrees' } });
                }}
              />
            </LazyBoundary>
          </Popover>

          <Button
            ref={branchRef}
            variant="ghost"
            size="sm"
            icon={<BranchGlyph className="size-icon-sm" />}
            labelClassName="max-w-36"
            shrinkable
            title={`Branch: ${branchLabel}`}
            aria-label={`Branch: ${branchLabel}`}
            aria-expanded={branchOpen}
            aria-haspopup="dialog"
            onPointerEnter={warmStartBranchMenu}
            onPointerDown={warmStartBranchMenu}
            onFocus={warmStartBranchMenu}
            onClick={() => {
              warmStartBranchMenu();
              setRepoOpen(false);
              setLocOpen(false);
              if (branchOpen) closeBranchMenu();
              else setBranchOpen(true);
            }}
          >
            {branchLabel}
          </Button>
          <Popover
            open={branchOpen}
            onClose={closeBranchMenu}
            anchorRef={branchRef}
            label={branchPopoverLabel}
            placement="bottom-start"
            width={320}
          >
            <LazyBoundary
              loading={<StartMenuLoading label={branchPopoverLabel} />}
              onError={() => {
                closeBranchMenu();
                toast.error('The branch menu could not be loaded. Reload the window to retry.');
              }}
            >
              <LazyStartBranchMenu
                onClose={closeBranchMenu}
                cwd={cwd}
                env={env}
                branches={branches}
                worktrees={worktrees}
                uncommittedFiles={diffStat?.files ?? 0}
                base={base}
                executionMode={draft.executionMode}
                onStartIn={startIn}
                onRefresh={refresh}
                onPopoverLabelChange={setBranchPopoverLabelOverride}
              />
            </LazyBoundary>
          </Popover>
        </>
      )}
    </div>
  );
}
