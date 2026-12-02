import { useEffect, useRef, useState } from 'react';
import { Check, ExternalLink, Plus, Spinner, Trash, X } from '@droidex/icons';
import { Popover } from '../ui/Popover';
import { BranchWorktreeCreateForm } from './BranchWorktreeCreateForm';
import { Menu } from '../ui/Menu';
import { Row, RowCaret } from '../ui/Row';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { isWorktreeInUse, removeGitWorktree, worktreeName } from '../../lib/git';
import { activeSessionCwds } from '../../lib/sessions';
import { selectedChats } from '../../features/tabs/tabStrip';
import { utilityTerminalCwds } from '../../lib/utilityPanel';
import { useBusyAction } from '../../hooks/useBusyAction';
import { toast } from '../../lib/toast';
import { reanchorSessionsForWorktreeRemoval } from '../../lib/commands';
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

export function WorktreeMenu({
  cwd,
  env,
  worktrees,
  branches,
  onChanged,
}: {
  cwd: string;
  env: GitEnvironment | null;
  worktrees: GitWorktree[];
  branches: GitBranchList | null;
  onChanged: () => void;
}) {
  const dispatch = useStoreDispatch();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [creating, setCreating] = useState(false);
  const { busy, run } = useBusyAction();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  // Reset transient menu state when it closes so reopening never shows a stale
  // confirm affordance or a half-filled create form from the previous open.
  useEffect(() => {
    if (open) return;
    setConfirming(null);
    setCreating(false);
  }, [open]);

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
    setOpen(false);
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
      <Row
        ref={anchorRef}
        icon={<WorktreeIcon className="size-icon-md" />}
        label={current ? worktreeName(current) : 'Worktree'}
        title="Worktrees"
        onClick={() => {
          setOpen((v) => !v);
        }}
        active={open}
        aria-expanded={open}
        aria-haspopup="dialog"
        meta={worktrees.length > 1 ? String(worktrees.length) : undefined}
        trailing={<RowCaret open={open} />}
      />

      <Popover
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={anchorRef}
        label="Worktrees"
        placement="bottom-end"
        width={288}
      >
        <div className="min-h-0 flex-1 overflow-y-auto py-1">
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
              onCancel={() => {
                setCreating(false);
              }}
              onCreated={(path, branch) => {
                setCreating(false);
                onChanged();
                openInNewChat(path, branch);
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
      </Popover>
    </>
  );
}
