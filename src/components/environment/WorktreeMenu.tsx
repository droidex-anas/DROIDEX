import { lazy, Suspense, useRef, useState } from 'react';
import { Popover } from '../ui/Popover';
import { Row, RowCaret } from '../ui/Row';
import { LazyBoundary } from '../ui/LazyBoundary';
import { worktreeName } from '../../lib/git';
import { usePopoverBusyAction } from '../../hooks/useBusyAction';
import type { GitBranchList, GitEnvironment, GitWorktree } from '../../types/vcs';
import { WorktreeIcon } from '../icons/WorktreeIcon';

const LazyBody = lazy(() => import('./WorktreeMenuBody'));

// The always-visible Row trigger stays synchronous: only the closed-by-default
// popover body is lazy, so first paint never pops in or shifts, and a failed
// chunk is contained inside the popover by the boundary.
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
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const { busy, run, close, closeFromAction } = usePopoverBusyAction(() => {
    setOpen(false);
  });
  // A removal keeps running when the menu closes, so its progress state lives
  // here in the persistent shell rather than in the unmounting lazy body.
  const [removing, setRemoving] = useState<string | null>(null);
  const current = worktrees.find((w) => w.isCurrent);

  return (
    <>
      <Row
        ref={anchorRef}
        icon={<WorktreeIcon className="size-icon-md" />}
        label={current ? worktreeName(current) : 'Worktree'}
        title="Worktrees"
        onClick={() => {
          if (open) close();
          else setOpen(true);
        }}
        active={open}
        aria-expanded={open}
        aria-haspopup="dialog"
        meta={worktrees.length > 1 ? String(worktrees.length) : undefined}
        trailing={<RowCaret open={open} />}
      />

      <Popover
        open={open}
        onClose={close}
        anchorRef={anchorRef}
        label="Worktrees"
        placement="bottom-end"
        width={288}
      >
        <LazyBoundary
          fallback={<div className="p-3 text-label text-muted">Worktrees unavailable</div>}
        >
          <Suspense fallback={<div className="h-40" />}>
            <LazyBody
              cwd={cwd}
              env={env}
              worktrees={worktrees}
              branches={branches}
              onChanged={onChanged}
              busy={busy}
              run={run}
              close={close}
              closeFromAction={closeFromAction}
              removing={removing}
              setRemoving={setRemoving}
            />
          </Suspense>
        </LazyBoundary>
      </Popover>
    </>
  );
}
