import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, Plus, Search, Spinner } from '@droidex/icons';
import { GitBranchIcon } from './GithubIcons';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import { Menu } from '../ui/Menu';
import { checkoutGitBranch, createGitBranch, stripRemotePrefix } from '../../lib/git';
import type { ChatExecutionMode } from '../../lib/chatWorkspace';
import { searchItems } from '../../lib/searchMatch';
import { useGitFetchOnOpen } from '../../hooks/useGitFetchOnOpen';
import { useBusyAction } from '../../hooks/useBusyAction';
import { toast } from '../../lib/toast';
import { FOCUSABLE_SELECTOR } from '../../lib/focusTrap';
import type { GitBranchList, GitEnvironment, GitWorktree } from '../../types/vcs';

// The pointer is the highlight in these popover lists: elevated on light,
// active on dark, where the raised layer already is the elevated rung.
const ITEM_HOVER = 'hover:bg-elevated dark:hover:bg-active';

export function StartBranchMenu({
  onClose,
  cwd,
  env,
  branches,
  worktrees,
  uncommittedFiles,
  base,
  executionMode,
  onStartIn,
  onRefresh,
  onPopoverLabelChange,
}: {
  onClose: () => void;
  cwd: string;
  env: GitEnvironment | null;
  branches: GitBranchList | null;
  worktrees: GitWorktree[];
  uncommittedFiles: number;
  base: string;
  executionMode: ChatExecutionMode;
  onStartIn: (path: string, branch?: string, executionMode?: ChatExecutionMode) => void;
  onRefresh: () => void;
  onPopoverLabelChange: (label: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  // The eager popover owns focus while this lazy body loads. Only steal it
  // from the panel itself; focus anywhere else is already the user's choice.
  useEffect(() => {
    const panel = rootRef.current?.closest('[role="dialog"]');
    if (!(panel instanceof HTMLElement) || document.activeElement !== panel) return;
    const first = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).find(
      (element) => element.tabIndex >= 0,
    );
    first?.focus({ preventScroll: true });
  }, []);
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState<{ branch: string; remote: boolean } | null>(null);
  const [creatingNew, setCreatingNew] = useState(false);
  const [newName, setNewName] = useState('');
  const { busy, run } = useBusyAction();
  const fetching = useGitFetchOnOpen(true, cwd, onRefresh, env?.repoRoot ?? undefined);

  const repoRoot = worktrees.find((worktree) => worktree.isMain)?.path ?? env?.repoRoot ?? cwd;
  const current = env?.branch ?? null;
  const createsWorktree = executionMode !== 'local';
  const selected = createsWorktree ? base : current;

  const reset = () => {
    setPending(null);
    setCreatingNew(false);
    setNewName('');
    setQuery('');
  };
  const close = () => {
    reset();
    onClose();
  };

  const { locals, remotes } = useMemo(() => {
    const recentFirst = [...(branches?.local ?? [])].sort((a, b) => {
      if (a.name === selected) return -1;
      if (b.name === selected) return 1;
      return b.committerDate - a.committerDate;
    });
    const locals = searchItems(query, recentFirst, (b) => [b.name]);
    // Keep remote entries visible even when a local branch shares the short
    // name — the user may want to create a worktree from a different remote's
    // version (e.g. upstream/foo vs origin/foo). The repository default stays
    // first, including inside search ties, because it is the expected base.
    const remoteFirst = [...(branches?.remote ?? [])].sort((a, b) => {
      if (a.name === env?.defaultRef) return -1;
      if (b.name === env?.defaultRef) return 1;
      return 0;
    });
    const remotes = searchItems(query, remoteFirst, (r) => [r.name]);
    return { locals, remotes };
  }, [branches, env?.defaultRef, query, selected]);

  const worktreeFor = (branch: string) =>
    worktrees.find((w) => w.branch === branch && w.path && !w.bare);

  const pickBranch = (branch: string, remote: boolean) => {
    if (createsWorktree) {
      onStartIn(repoRoot, branch, executionMode);
      close();
      return;
    }

    // Match worktrees by the local short name: a remote entry like origin/foo
    // must resolve to a worktree whose branch is `foo`, not the prefixed ref.
    const localName = remote ? stripRemotePrefix(branch, env?.remotes) : branch;
    const wt = worktreeFor(localName);
    if (wt?.path) {
      // A remote pick reuses the branch's existing local worktree, which may
      // trail the remote ref; say so instead of silently substituting it.
      if (remote && branch !== localName) {
        toast.info(`Opened existing worktree on ${localName}; pull there to sync with ${branch}`);
      }
      onStartIn(wt.path, localName, 'local');
      close();
      return;
    }
    if (!remote && branch === current) {
      onStartIn(cwd, branch, 'local');
      close();
      return;
    }
    setPending({ branch, remote });
  };

  const checkoutLocally = () =>
    run(async () => {
      if (!pending) return;
      try {
        const res = await checkoutGitBranch(cwd, { ref: pending.branch });
        if (res.ok) {
          // Start where the checkout actually happened. checkoutGitBranch runs in
          // `cwd`, so a linked worktree (cwd !== repoRoot) must start in that
          // worktree, not the main repo root which is still on its own branch.
          // Only a remote ref carries a remote prefix to strip; a local branch
          // like `feature/foo` must be recorded verbatim, not collapsed to `foo`.
          onStartIn(
            cwd,
            pending.remote ? stripRemotePrefix(pending.branch, env?.remotes) : pending.branch,
            'local',
          );
          onRefresh();
          close();
        } else if (res.reason === 'dirty') {
          toast.error('Commit or stash your changes before checking out locally');
        } else {
          toast.error(res.message ?? 'Could not checkout');
        }
      } catch {
        toast.error('Could not checkout');
      }
    });

  const createNewBranch = () =>
    run(async () => {
      const branch = newName.trim();
      if (!branch) return;
      try {
        const res = await createGitBranch(cwd, { name: branch, base, checkout: true });
        if (res.ok) {
          toast.success(`Checked out ${branch}`);
          onStartIn(cwd, branch, 'local');
          onRefresh();
          close();
        } else {
          toast.error(res.message ?? 'Could not create branch');
        }
      } catch {
        toast.error('Could not create branch');
      }
    });

  const defaultRemote = createsWorktree
    ? remotes.find((remote) => remote.name === env?.defaultRef)
    : undefined;
  const otherRemotes = remotes.filter((remote) => remote !== defaultRemote);
  const remoteRow = (remote: { name: string }) => (
    <button
      key={remote.name}
      onClick={() => {
        pickBranch(remote.name, true);
      }}
      aria-pressed={remote.name === selected}
      className={`flex w-full items-center gap-2.5 px-2.5 py-1.5 text-left transition-colors ${ITEM_HOVER}`}
    >
      <GitBranchIcon size={14} className="shrink-0 text-muted" />
      <span className="min-w-0 flex-1 truncate text-body text-secondary">{remote.name}</span>
      {remote.name === selected && (
        <Check aria-hidden="true" className="size-icon-sm shrink-0 text-accent" />
      )}
    </button>
  );

  let popoverLabel = 'Choose local branch';
  if (createsWorktree) popoverLabel = 'Choose worktree base';
  if (pending) popoverLabel = `Checkout ${pending.branch}`;
  useEffect(() => {
    onPopoverLabelChange(popoverLabel);
  }, [onPopoverLabelChange, popoverLabel]);
  let selectedDescription = 'No uncommitted changes';
  if (createsWorktree) selectedDescription = 'Selected base';
  else if (uncommittedFiles > 0) {
    selectedDescription = `Uncommitted: ${String(uncommittedFiles)} file${uncommittedFiles === 1 ? '' : 's'}`;
  }

  return (
    <div ref={rootRef}>
      {pending ? (
        <div className="p-2.5">
          <Button
            variant="ghost"
            size="sm"
            icon={ChevronLeft}
            className="mb-2"
            onClick={() => {
              setPending(null);
            }}
          >
            Branches
          </Button>
          <div className="mb-1 text-body text-primary">
            Checkout <span className="font-medium">{pending.branch}</span> locally?
          </div>
          <div className="mb-2 text-caption text-muted">
            {uncommittedFiles > 0
              ? `Your current checkout has ${String(uncommittedFiles)} uncommitted file${uncommittedFiles === 1 ? '' : 's'}.`
              : 'This changes the branch in your current checkout.'}
          </div>
          <Button
            variant="primary"
            size="sm"
            loading={busy}
            disabled={busy}
            className="ml-auto"
            onClick={() => void checkoutLocally()}
          >
            Checkout locally
          </Button>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2 bg-bg/40 px-2.5 py-2">
            <Search className="size-icon-sm shrink-0 text-muted" />
            <Input
              variant="embedded"
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
              }}
              placeholder="Search branches"
              aria-label="Search branches"
            />
            {fetching && (
              <Spinner className="size-icon-sm shrink-0 motion-safe:animate-spin-slow text-accent" />
            )}
          </div>
          <div className="max-h-72 overflow-y-auto py-1">
            {defaultRemote && (
              <>
                <Menu.Label className="px-2.5">Default base</Menu.Label>
                {remoteRow(defaultRemote)}
              </>
            )}

            <Menu.Label className="px-2.5">Branches</Menu.Label>
            {locals.map((b) => (
              <button
                key={b.name}
                onClick={() => {
                  pickBranch(b.name, false);
                }}
                aria-pressed={b.name === selected}
                className={`flex w-full items-center gap-2.5 px-2.5 py-1.5 text-left transition-colors ${ITEM_HOVER}`}
              >
                <GitBranchIcon size={14} className="shrink-0 text-muted" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body text-primary">{b.name}</span>
                  {b.name === selected ? (
                    <span className="block truncate text-caption text-muted">
                      {selectedDescription}
                    </span>
                  ) : (
                    b.subject && (
                      <span className="block truncate text-caption text-muted">{b.subject}</span>
                    )
                  )}
                </span>
                {b.name === selected && (
                  <Check aria-hidden="true" className="size-icon-sm shrink-0 text-accent" />
                )}
              </button>
            ))}

            {otherRemotes.length > 0 && <Menu.Label className="px-2.5 pt-2">Remote</Menu.Label>}
            {otherRemotes.map(remoteRow)}

            {locals.length === 0 && remotes.length === 0 && (
              <div className="px-2.5 py-2 text-caption text-muted">No branches match</div>
            )}
          </div>

          {executionMode === 'local' && (
            <div className="bg-bg/40 p-1.5">
              {creatingNew ? (
                <div className="space-y-1.5">
                  <Input
                    variant="compact"
                    autoFocus
                    value={newName}
                    onChange={(e) => {
                      setNewName(e.target.value);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void createNewBranch();
                    }}
                    placeholder="new-branch-name"
                    aria-label="New branch name"
                    spellCheck={false}
                    autoCorrect="off"
                    autoCapitalize="off"
                  />
                  <div className="px-0.5 text-caption text-muted">
                    Branches off <span className="text-secondary">{base}</span>
                  </div>
                  <div className="flex items-center justify-end gap-1.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setCreatingNew(false);
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      loading={busy}
                      disabled={!newName.trim() || busy}
                      onClick={() => void createNewBranch()}
                    >
                      Create & start
                    </Button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => {
                    setCreatingNew(true);
                  }}
                  className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-body text-primary transition-colors ${ITEM_HOVER}`}
                >
                  <Plus className="size-icon-sm shrink-0 text-muted" />
                  Create and checkout new branch…
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
