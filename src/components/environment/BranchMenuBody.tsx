import { useMemo, useState } from 'react';
import { AlertTriangle, Plus, GitBranch } from '@droidex/icons';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import { Menu } from '../ui/Menu';
import { Picker, usePicker } from '../ui/Picker';
import { checkoutGitBranch, createGitBranch, aheadBehindLabel } from '../../lib/git';
import { useGitFetchOnOpen } from '../../hooks/useGitFetchOnOpen';
import { toast } from '../../lib/toast';
import type { GitActionResult, GitBranchList, GitEnvironment } from '../../types/vcs';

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

  const currentIndex = local.findIndex((b) => b.current);
  const picker = usePicker(local.length + remote.length, query ? 0 : currentIndex);

  return (
    <Picker state={picker}>
      <Picker.Search
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
        }}
        placeholder="Search branches"
        aria-label="Search branches"
        busy={busy || fetching}
      />

      {dirtyRef && (
        <div className="flex items-center gap-2 bg-warning-soft px-3.5 py-2 text-body text-primary">
          <AlertTriangle className="size-icon-sm shrink-0 text-warning" />
          <span className="flex-1">Uncommitted changes.</span>
          <button
            onClick={() => {
              void doCheckout(dirtyRef, true);
            }}
            disabled={busy}
            className="h-control-sm rounded-md bg-warning/25 px-2 text-label font-medium text-warning transition-colors hover:bg-warning/40 disabled:opacity-40"
          >
            Switch anyway
          </button>
        </div>
      )}

      <Picker.List label="Branches">
        <Menu.Label>Branches</Menu.Label>
        {local.map((b, index) => {
          const ab = aheadBehindLabel(b.ahead, b.behind);
          return (
            <Picker.Option
              key={b.name}
              index={index}
              icon={GitBranch}
              checked={b.current}
              disabled={busy || fetching}
              onSelect={() => {
                if (!b.current) void doCheckout(b.name);
              }}
            >
              <span className="min-w-0 flex-1 truncate">{b.name}</span>
              {ab && <Menu.Meta>{ab}</Menu.Meta>}
            </Picker.Option>
          );
        })}
        {localOverflow > 0 && (
          <Menu.Note className="tabular-nums">
            + {localOverflow} more, refine the search to see them
          </Menu.Note>
        )}

        {remote.length > 0 && <Menu.Label>Remote</Menu.Label>}
        {remote.map((b, index) => (
          <Picker.Option
            key={b.name}
            index={local.length + index}
            icon={GitBranch}
            disabled={busy || fetching}
            onSelect={() => {
              void doCheckout(b.name);
            }}
          >
            <span className="min-w-0 flex-1 truncate text-secondary">{b.name}</span>
          </Picker.Option>
        ))}
        {remoteOverflow > 0 && (
          <Menu.Note className="tabular-nums">
            + {remoteOverflow} more, refine the search to see them
          </Menu.Note>
        )}
      </Picker.List>

      <Picker.Footer>
        {creating ? (
          <div className="flex items-center gap-2">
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
          <Picker.Action
            icon={Plus}
            onClick={() => {
              setCreating(true);
            }}
          >
            Create and checkout new branch…
          </Picker.Action>
        )}
      </Picker.Footer>
    </Picker>
  );
}
