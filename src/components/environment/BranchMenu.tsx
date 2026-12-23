import { GitBranch, GitCommit } from '@droidex/icons';
import { lazy, useRef, useState } from 'react';
import { Popover } from '../ui/Popover';
import { Row, RowCaret } from '../ui/Row';
import { LazyBoundary } from '../ui/LazyBoundary';
import { usePopoverBusyAction } from '../../hooks/useBusyAction';
import type { GitBranchList, GitEnvironment } from '../../types/vcs';

const LazyBody = lazy(() => import('./BranchMenuBody'));

// The always-visible Row trigger stays synchronous: only the closed-by-default
// popover body is lazy, so first paint never pops in or shifts, and a failed
// chunk is contained inside the popover by the boundary.
export function BranchMenu({
  cwd,
  env,
  branches,
  live,
  onChanged,
}: {
  cwd: string;
  env: GitEnvironment | null;
  branches: GitBranchList | null;
  live: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const { busy, run, close, closeFromAction } = usePopoverBusyAction(() => {
    setOpen(false);
  });
  // A checkout keeps running when the menu closes: its dirty result must greet
  // the reopened menu, so the pending target lives in the persistent shell.
  const [dirtyRef, setDirtyRef] = useState<string | null>(null);

  const current = env?.branch ?? null;
  // Detached HEAD has no branch name; show the short SHA with a commit glyph,
  // the same readout classic editors use for a checked-out commit.
  const detachedSha = current ? null : (env?.head?.slice(0, 7) ?? null);
  let title = 'Detached HEAD';
  if (current) title = `On branch ${current}`;
  else if (detachedSha) title = `Detached HEAD at ${detachedSha}`;

  return (
    <>
      <Row
        ref={anchorRef}
        icon={
          current ? <GitBranch className="size-icon-md" /> : <GitCommit className="size-icon-md" />
        }
        label={current ? 'Branch' : 'Commit'}
        value={current ?? detachedSha ?? 'Detached HEAD'}
        title={title}
        onClick={() => {
          if (open) close();
          else setOpen(true);
        }}
        active={open}
        aria-expanded={open}
        aria-haspopup="dialog"
        trailing={<RowCaret open={open} />}
      />

      <Popover
        open={open}
        onClose={close}
        anchorRef={anchorRef}
        label="Switch branch"
        placement="bottom-end"
        width={288}
      >
        <LazyBoundary
          error={<div className="p-3 text-label text-muted">Branches unavailable</div>}
          loading={<div className="h-40" />}
        >
          <LazyBody
            cwd={cwd}
            env={env}
            branches={branches}
            live={live}
            onChanged={onChanged}
            busy={busy}
            run={run}
            closeFromAction={closeFromAction}
            dirtyRef={dirtyRef}
            setDirtyRef={setDirtyRef}
          />
        </LazyBoundary>
      </Popover>
    </>
  );
}
