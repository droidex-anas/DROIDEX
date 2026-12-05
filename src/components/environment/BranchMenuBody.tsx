import { useMemo, useState } from 'react';
import { AlertTriangle, Check, Plus, Search, Spinner } from '@droidex/icons';
import { GitBranchIcon } from './GithubIcons';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import { Menu } from '../ui/Menu';
import { checkoutGitBranch, createGitBranch, aheadBehindLabel } from '../../lib/git';
import { useGitFetchOnOpen } from '../../hooks/useGitFetchOnOpen';
import { toast } from '../../lib/toast';
import type { GitActionResult, GitBranchList, GitEnvironment } from '../../types/vcs';

// The pointer is the highlight in these popover lists: elevated on light,
// active on dark, where the raised layer already is the elevated rung.
const ITEM_HOVER = 'hover:bg-elevated dark:hover:bg-active';

// The branch popover body, lazy-loaded on first open. It only exists while the
// popover is open, so the fetch-on-open hook fires on mount and the search,
// create form and dirty prompt reset by unmounting rather than a reset close.
export default function BranchMenuBody({
  cwd,
  env,
  branches,
  live,
  onChanged,
  busy,
  run,
  closeFromAction,
  dirtyRef,
  setDirtyRef,
}: {
  cwd: string;
  env: GitEnvironment | null;
  branches: GitBranchList | null;
  live: boolean;
  onChanged: () => void;
  busy: boolean;
  run: (fn: () => Promise<void>) => Promise<void>;
  closeFromAction: () => void;
  dirtyRef: string | null;
  setDirtyRef: (ref: string | null) => void;
}) {
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const fetching = useGitFetchOnOpen(true, cwd, onChanged, env?.repoRoot ?? undefined);

  const current = env?.branch ?? null;

  const { local, localOverflow, remote, remoteOverflow } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = (name: string) => !q || name.toLowerCase().includes(q);
    const localAll = (branches?.local ?? []).filter((b) => match(b.name));
    const remoteAll = (branches?.remote ?? []).filter((b) => match(b.name));
    // Cap both lists the same way so a repo with hundreds of branches doesn't
    // mount hundreds of rows; a "more" hint surfaces the rest like the remote list.
    const MAX = 30;
    return {
      local: localAll.slice(0, MAX),
      localOverflow: Math.max(0, localAll.length - MAX),
      remote: remoteAll.slice(0, MAX),
      remoteOverflow: Math.max(0, remoteAll.length - MAX),
    };
  }, [branches, query]);

  const finish = (res: GitActionResult, label: string) => {
    if (res.ok) {
      toast.success(`Switched to ${label}`);
      closeFromAction();
      onChanged();
    } else if (res.reason === 'dirty') {
      setDirtyRef(label);
    } else {
      toast.error(res.message ?? `Could not switch to ${label}`);
    }
  };

  const doCheckout = (refName: string, allowDirty = false) =>
    run(async () => {
      if (live) {
        toast.error('Stop the agent before switching branches');
        return;
      }
      // Clear the previous dirty prompt now: if this attempt fails with a
      // non-dirty error, a stale banner would otherwise offer "Switch anyway"
      // for the earlier branch, force-checking-out the wrong ref.
      setDirtyRef(null);
      try {
        const res = await checkoutGitBranch(cwd, { ref: refName, allowDirty });
        finish(res, refName);
      } catch {
        toast.error(`Could not switch to ${refName}`);
      }
    });

  const doCreate = () =>
    run(async () => {
      const name = newName.trim();
      if (!name) return;
      if (live) {
        toast.error('Stop the agent before creating a branch');
        return;
      }
      try {
        const res = await createGitBranch(cwd, {
          name,
          base: current ?? undefined,
          checkout: true,
        });
        if (res.ok) {
          toast.success(`Created and checked out ${name}`);
          closeFromAction();
          onChanged();
        } else {
          toast.error(res.message ?? 'Could not create branch');
        }
      } catch {
        toast.error('Could not create branch');
      }
    });

  return (
    <>
      <div className="flex shrink-0 items-center gap-2 bg-bg/40 px-2.5 py-2">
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
        {(busy || fetching) && (
          <Spinner className="size-icon-sm shrink-0 motion-safe:animate-spin-slow text-accent" />
        )}
      </div>

      {dirtyRef && (
        <div className="flex items-center gap-2 bg-warning-soft px-2.5 py-2 text-body text-primary">
          <AlertTriangle className="size-icon-sm shrink-0 text-warning" />
          <span className="flex-1">Uncommitted changes.</span>
          <button
            onClick={() => {
              void doCheckout(dirtyRef, true);
            }}
            disabled={busy}
            className="rounded-sm bg-warning/25 px-2 py-0.5 text-caption font-medium text-warning transition-colors hover:bg-warning/40 disabled:opacity-40"
          >
            Switch anyway
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        <Menu.Label className="px-2.5">Branches</Menu.Label>
        {local.map((b) => {
          const ab = aheadBehindLabel(b.ahead, b.behind);
          return (
            <button
              key={b.name}
              onClick={() => {
                if (busy || fetching || b.current) return;
                void doCheckout(b.name);
              }}
              aria-disabled={busy || fetching}
              className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors ${ITEM_HOVER}`}
            >
              <GitBranchIcon size={14} className="shrink-0 text-muted" />
              <span className="min-w-0 flex-1 truncate text-body text-primary">{b.name}</span>
              {ab && <span className="shrink-0 text-caption tabular-nums text-muted">{ab}</span>}
              {b.current && <Check aria-hidden="true" className="size-icon-sm text-accent" />}
            </button>
          );
        })}
        {localOverflow > 0 && (
          <div className="px-2.5 py-1.5 text-caption tabular-nums text-muted">
            + {localOverflow} more, refine the search to see them
          </div>
        )}

        {remote.length > 0 && <Menu.Label className="px-2.5 pt-2">Remote</Menu.Label>}
        {remote.map((b) => {
          return (
            <button
              key={b.name}
              onClick={() => {
                if (busy || fetching) return;
                void doCheckout(b.name);
              }}
              aria-disabled={busy || fetching}
              className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors ${ITEM_HOVER}`}
            >
              <GitBranchIcon size={14} className="shrink-0 text-muted/70" />
              <span className="min-w-0 flex-1 truncate text-body text-secondary">{b.name}</span>
            </button>
          );
        })}
        {remoteOverflow > 0 && (
          <div className="px-2.5 py-1.5 text-caption tabular-nums text-muted">
            + {remoteOverflow} more, refine the search to see them
          </div>
        )}
      </div>

      <div className="shrink-0 bg-bg/40 p-1.5">
        {creating ? (
          <div className="flex items-center gap-1.5">
            <Input
              variant="compact"
              autoFocus
              value={newName}
              onChange={(e) => {
                setNewName(e.target.value);
              }}
              onKeyDown={(e) => e.key === 'Enter' && void doCreate()}
              placeholder="new-branch-name"
              aria-label="New branch name"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
            />
            <Button
              variant="primary"
              size="sm"
              loading={busy}
              disabled={!newName.trim() || busy}
              onClick={() => void doCreate()}
            >
              Create
            </Button>
          </div>
        ) : (
          <button
            onClick={() => {
              setCreating(true);
            }}
            className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-body text-primary transition-colors ${ITEM_HOVER}`}
          >
            <Plus className="size-icon-sm shrink-0 text-muted" />
            Create and checkout new branch…
          </button>
        )}
      </div>
    </>
  );
}
