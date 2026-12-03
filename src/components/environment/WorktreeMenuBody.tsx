import { useEffect, useRef, useState } from 'react';
import { Check, ExternalLink, Plus, Spinner, Trash, X } from '@droidex/icons';
import { Menu } from '../ui/Menu';
import { BranchWorktreeCreateForm } from './BranchWorktreeCreateForm';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { isWorktreeInUse, removeGitWorktree, worktreeName } from '../../lib/git';
import { activeSessionCwds } from '../../lib/sessions';
import { selectedChats } from '../../features/tabs/tabStrip';
import { utilityTerminalCwds } from '../../lib/utilityPanel';
import { toast } from '../../lib/toast';
import { reanchorSessionsForWorktreeRemoval } from '../../lib/commands';
import { FOCUSABLE_SELECTOR } from '../../lib/focusTrap';
import { removeWorktreeAndReanchor } from '../../lib/worktreeRemoval';
import type { GitBranchList, GitEnvironment, GitWorktree } from '../../types/vcs';
import { WorktreeIcon } from '../icons/WorktreeIcon';

// The pointer is the highlight in these popover lists: elevated on light,
// active on dark, where the raised layer already is the elevated rung.
const ITEM_HOVER = 'hover:bg-elevated dark:hover:bg-active';

function notifyWorktreeRemoved(reanchored: number, reanchorFailed: boolean): void {
  if (reanchorFailed) {
    toast.error('Worktree removed, but linked chats could not be moved to main');
    return;
  }
  const sessionsLabel = reanchored === 1 ? 'chat now uses' : 'chats now use';
  const message =
    reanchored > 0
      ? `Worktree removed; ${String(reanchored)} historical ${sessionsLabel} the main checkout`
      : 'Worktree removed';
  toast.success(message);
}

function sameStringList(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

// The worktree popover body, lazy-loaded on first open. The closed popover
// unmounts it, so the create form and pending confirms reset for the next open
// without a reset effect.
export default function WorktreeMenuBody({
  cwd,
  env,
  worktrees,
  branches,
  onChanged,
  busy,
  run,
  close,
  closeFromAction,
  removing,
  setRemoving,
}: {
  cwd: string;
  env: GitEnvironment | null;
  worktrees: GitWorktree[];
  branches: GitBranchList | null;
  onChanged: () => void;
  busy: boolean;
  run: (fn: () => Promise<void>) => Promise<void>;
  close: () => void;
  closeFromAction: () => void;
  removing: string | null;
  setRemoving: (path: string | null) => void;
}) {
  const dispatch = useStoreDispatch();
  const listRef = useRef<HTMLDivElement>(null);
  // The lazy body mounts after the Popover's initial focus scan has already
  // run, when the fallback left focus on the panel itself; hand it to the
  // first actionable control, as the scan would have for a synchronous body.
  // Focus anywhere else means the user already moved it, so leave it alone.
  useEffect(() => {
    const panel = listRef.current?.closest('[role="dialog"]');
    if (!(panel instanceof HTMLElement) || document.activeElement !== panel) return;
    const first = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).find(
      (element) => element.tabIndex >= 0,
    );
    first?.focus({ preventScroll: true });
  }, []);
  const [creating, setCreating] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);

  const current = worktrees.find((w) => w.isCurrent);
  const mainWorktree = worktrees.find((w) => w.isMain);
  const others = worktrees.filter((w) => !w.isCurrent && !w.bare && w.path);
  const sessionCwds = useStoreSelector(
    (state) =>
      activeSessionCwds({
        sessions: Object.values(state.sessions),
        selectedAppSessionIds: selectedChats(state),
        draftCwd: state.draftChat?.cwd,
        childSessions: state.childSessions,
        childRuntime: state.childRuntime,
        pinnedCwds: utilityTerminalCwds(
          state.utilityPanels,
          Object.fromEntries(
            Object.entries(state.sessions).map(([id, session]) => [id, session.cwd]),
          ),
        ),
      }).sort(),
    sameStringList,
  );

  const openInNewChat = (path: string, branch?: string | null) => {
    dispatch({
      type: 'START_CHAT',
      cwd: path,
      executionMode: 'local',
      branch: branch ?? undefined,
    });
    close();
  };

  const removeWorktree = (path: string) =>
    run(async () => {
      setRemoving(path);
      try {
        const mainPath = mainWorktree?.path;
        if (!mainPath) {
          toast.error('Could not find the main checkout for this repository');
          return;
        }
        const {
          result: res,
          reanchored,
          reanchorFailed,
        } = await removeWorktreeAndReanchor(
          () => removeGitWorktree(cwd, { path }),
          () => reanchorSessionsForWorktreeRemoval(path, mainPath),
        );
        if (res.ok) {
          notifyWorktreeRemoved(reanchored, reanchorFailed);
          onChanged();
        } else if (
          res.reason === 'git_error' &&
          /not.*clean|dirty|contains modified/i.test(res.message ?? '')
        ) {
          toast.error('Worktree has changes — commit or discard first');
        } else {
          toast.error(res.message ?? 'Could not remove worktree');
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Could not prepare worktree removal');
      } finally {
        setRemoving(null);
      }
    });

  return (
    <>
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto py-1">
        <Menu.Label className="px-2.5">This session</Menu.Label>
        {current && (
          <div className="flex items-center gap-2 px-2.5 py-1.5">
            <Check aria-hidden="true" className="size-icon-sm shrink-0 text-accent" />
            <span className="min-w-0 flex-1 truncate text-body text-primary">
              {worktreeName(current)}
            </span>
            <span className="shrink-0 text-caption text-muted">{current.head}</span>
          </div>
        )}

        {others.length > 0 && <Menu.Label className="px-2.5 pt-2">Other worktrees</Menu.Label>}
        {others.map((w) => (
          <div
            key={w.path}
            className={`group flex items-center gap-2 px-2.5 py-1.5 transition-colors ${ITEM_HOVER}`}
          >
            <button
              onClick={() => {
                if (w.path) openInNewChat(w.path, w.branch);
              }}
              title="Open this worktree in a new chat"
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              <WorktreeIcon className="size-icon-sm shrink-0 text-muted" />
              <span className="min-w-0 flex-1 truncate text-body text-secondary">
                {worktreeName(w)}
              </span>
              <ExternalLink className="size-icon-sm shrink-0 text-muted/60" />
            </button>
            {w.isMain ? (
              <span
                title="The repository's main worktree can't be removed"
                className="shrink-0 rounded-xs bg-elevated px-1.5 py-0.5 text-caption text-muted"
              >
                main
              </span>
            ) : w.path && isWorktreeInUse(w.path, sessionCwds) ? (
              <span
                title="A chat is currently using this worktree"
                className="shrink-0 rounded-xs bg-elevated px-1.5 py-0.5 text-caption text-muted"
              >
                in use
              </span>
            ) : removing === w.path ? (
              <Spinner className="size-icon-sm shrink-0 motion-safe:animate-spin-slow text-muted" />
            ) : confirming === w.path ? (
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  onClick={() => {
                    setConfirming(null);
                    if (w.path) void removeWorktree(w.path);
                  }}
                  disabled={busy}
                  title="Confirm removal"
                  className="rounded-xs p-1 text-warning hover:bg-warning-soft disabled:opacity-40"
                >
                  <Check className="size-icon-sm" />
                </button>
                <button
                  onClick={() => {
                    setConfirming(null);
                  }}
                  title="Cancel"
                  className="rounded-xs p-1 text-muted hover:bg-elevated"
                >
                  <X className="size-icon-sm" />
                </button>
              </div>
            ) : (
              <button
                onClick={() => {
                  if (w.path) setConfirming(w.path);
                }}
                disabled={busy}
                title="Remove worktree"
                className="shrink-0 rounded-xs p-1 text-muted/0 transition-colors group-hover:text-muted hover:!text-warning disabled:opacity-40"
              >
                <Trash className="size-icon-sm" />
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="shrink-0 bg-bg/40 p-1.5">
        {creating ? (
          <BranchWorktreeCreateForm
            cwd={cwd}
            env={env}
            branches={branches}
            busy={busy}
            run={run}
            onCancel={() => {
              setCreating(false);
            }}
            onCreated={(path, branch) => {
              setCreating(false);
              onChanged();
              dispatch({
                type: 'START_CHAT',
                cwd: path,
                executionMode: 'local',
                branch,
              });
              // Completion-driven closure: a close/reopen during creation keeps
              // the reopened menu open, exactly like a completed checkout.
              closeFromAction();
            }}
          />
        ) : (
          <button
            onClick={() => {
              setCreating(true);
            }}
            className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-body text-primary transition-colors ${ITEM_HOVER}`}
          >
            <Plus className="size-icon-sm shrink-0 text-muted" />
            New persistent worktree…
          </button>
        )}
      </div>
    </>
  );
}
