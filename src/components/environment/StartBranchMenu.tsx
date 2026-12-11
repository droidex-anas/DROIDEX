import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, Plus, GitBranch } from '@droidex/icons';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import { Menu } from '../ui/Menu';
import { Picker, usePicker } from '../ui/Picker';
import { checkoutGitBranch, createGitBranch, stripRemotePrefix } from '../../lib/git';
import type { ChatExecutionMode } from '../../lib/chatWorkspace';
import { searchItems } from '../../lib/searchMatch';
import { useGitFetchOnOpen } from '../../hooks/useGitFetchOnOpen';
import { useBusyAction } from '../../hooks/useBusyAction';
import { toast } from '../../lib/toast';
import type { GitBranchList, GitEnvironment, GitWorktree } from '../../types/vcs';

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
  // The keys walk the rows in the order they show: the default base, the
  // local branches, then the other remotes.
  const names = [
    ...(defaultRemote ? [defaultRemote.name] : []),
    ...locals.map((b) => b.name),
    ...otherRemotes.map((r) => r.name),
  ];
  const picker = usePicker(names.length, query ? 0 : names.findIndex((name) => name === selected));
  const remoteRow = (remote: { name: string }, index: number) => (
    <Picker.Option
      key={remote.name}
      index={index}
      icon={GitBranch}
      checked={remote.name === selected}
      onSelect={() => {
        pickBranch(remote.name, true);
      }}
    >
      <span className="min-w-0 flex-1 truncate text-secondary">{remote.name}</span>
    </Picker.Option>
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
    <div>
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
            Checkout <span className="text-body-strong">{pending.branch}</span> locally?
          </div>
          <div className="mb-2 text-caption tabular-nums text-muted">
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
        <Picker state={picker}>
          <Picker.Search
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
            placeholder="Search branches"
            aria-label="Search branches"
            busy={fetching}
          />
          <Picker.List label="Branches" className="max-h-72">
            {defaultRemote && (
              <>
                <Menu.Label>Default base</Menu.Label>
                {remoteRow(defaultRemote, 0)}
              </>
            )}

            <Menu.Label>Branches</Menu.Label>
            {locals.map((b, index) => (
              <Picker.Option
                key={b.name}
                index={(defaultRemote ? 1 : 0) + index}
                icon={GitBranch}
                checked={b.name === selected}
                onSelect={() => {
                  pickBranch(b.name, false);
                }}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{b.name}</span>
                  {b.name === selected ? (
                    <Menu.Description className="truncate">{selectedDescription}</Menu.Description>
                  ) : (
                    b.subject && (
                      <Menu.Description className="truncate">{b.subject}</Menu.Description>
                    )
                  )}
                </span>
              </Picker.Option>
            ))}

            {otherRemotes.length > 0 && <Menu.Label>Remote</Menu.Label>}
            {otherRemotes.map((remote, index) =>
              remoteRow(remote, names.length - otherRemotes.length + index),
            )}

            {locals.length === 0 && remotes.length === 0 && (
              <Menu.Note>No branches match</Menu.Note>
            )}
          </Picker.List>

          {executionMode === 'local' && (
            <Picker.Footer>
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
                <Picker.Action
                  icon={Plus}
                  onClick={() => {
                    setCreatingNew(true);
                  }}
                >
                  Create and checkout new branch…
                </Picker.Action>
              )}
            </Picker.Footer>
          )}
        </Picker>
      )}
    </div>
  );
}
