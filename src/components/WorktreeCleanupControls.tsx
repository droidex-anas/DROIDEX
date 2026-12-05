import { useRef, useState } from 'react';
import { useStoreApi } from '../hooks/useStore';
import { Trash } from '@droidex/icons';
import { worktreeName } from '../lib/git';
import { toast } from '../lib/toast';
import { removeTemporaryWorktree, safeTemporaryWorktrees } from '../lib/worktreeCleanup';
import {
  temporaryWorktreeCandidates,
  type TemporaryWorktreeCandidate,
} from '../lib/worktreeSettings';
import type { GitWorktree } from '../types/vcs';
import { Button } from './ui/Button';
import { Dialog, DialogActions, DialogTitle } from './ui/Dialog';

interface WorktreeCleanupControlsProps {
  repositories: { root: string; worktrees: GitWorktree[] }[];
  getSessionCwds: () => string[];
  disabled: boolean;
  onComplete: () => Promise<void>;
}

function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? '' : 's'}`;
}

export function WorktreeCleanupControls({
  repositories,
  getSessionCwds,
  disabled,
  onComplete,
}: WorktreeCleanupControlsProps) {
  const store = useStoreApi();
  const [scanning, setScanning] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [candidates, setCandidates] = useState<TemporaryWorktreeCandidate[] | null>(null);
  const scanRequest = useRef(0);

  const scan = async () => {
    if (scanning || removing || disabled) return;
    const requestId = ++scanRequest.current;
    setScanning(true);
    try {
      const temporary = temporaryWorktreeCandidates(repositories, getSessionCwds());
      const safe = await safeTemporaryWorktrees(temporary);
      if (requestId !== scanRequest.current) return;
      if (safe.length === 0) {
        toast.info('No finished temporary worktrees to clean up.');
        return;
      }
      setCandidates(safe);
    } finally {
      if (requestId === scanRequest.current) setScanning(false);
    }
  };

  const removeCandidates = async () => {
    const requested = candidates ?? [];
    if (requested.length === 0 || removing) return;
    setRemoving(true);
    let removed = 0;
    let skipped = 0;
    let failed = 0;
    let reanchorFailed = 0;
    try {
      for (const candidate of requested) {
        const outcome = await removeTemporaryWorktree(candidate, getSessionCwds, store.subscribe);
        if (outcome === 'removed') removed += 1;
        else if (outcome === 'removedWithoutReanchor') {
          removed += 1;
          reanchorFailed += 1;
        } else if (outcome === 'failed') failed += 1;
        else skipped += 1;
      }

      if (removed > 0) toast.success(`Deleted ${plural(removed, 'finished temporary worktree')}.`);
      if (skipped > 0)
        toast.info(
          `Kept ${plural(skipped, 'worktree')}: used by an open or warm chat, no longer safe to remove, or cleanup expired. Close idle chats or try again later.`,
        );
      if (reanchorFailed > 0)
        toast.error(
          `Deleted ${plural(reanchorFailed, 'worktree')}, but linked chat folders could not be updated. Choose the main checkout when reopening them.`,
        );
      if (failed > 0) toast.error(`Could not delete ${plural(failed, 'worktree')}.`);
      setCandidates(null);
      await onComplete();
    } finally {
      setRemoving(false);
    }
  };

  return (
    <>
      <Button
        variant="ghost"
        icon={Trash}
        loading={scanning}
        disabled={disabled || removing}
        onClick={() => void scan()}
      >
        Clean up
      </Button>
      {candidates && (
        <Dialog
          role="alertdialog"
          onClose={() => {
            setCandidates(null);
          }}
          dismissible={!removing}
          aria-describedby="worktree-cleanup-description"
          aria-busy={removing}
        >
          <DialogTitle>Clean up finished worktrees?</DialogTitle>
          <div id="worktree-cleanup-description" className="mt-4 rounded-lg bg-elevated p-4">
            <p className="text-body-strong tabular-nums text-secondary">
              {plural(candidates.length, 'temporary worktree')} will be deleted.
            </p>
            <p className="mt-1 text-body text-secondary">
              Each one is checked again before deletion. Worktrees with unmerged commits,
              uncommitted changes, unknown local files, or an active chat stay untouched. Only
              generated dependency or build output is treated as disposable.
            </p>
          </div>
          <ul className="mt-4 max-h-40 space-y-1.5 overflow-y-auto text-body text-muted">
            {candidates.map((candidate) => (
              <li key={candidate.path} className="truncate" title={candidate.path}>
                {worktreeName({ path: candidate.path, branch: null })}
              </li>
            ))}
          </ul>
          <DialogActions>
            <Button
              variant="ghost"
              onClick={() => {
                setCandidates(null);
              }}
              disabled={removing}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              icon={Trash}
              loading={removing}
              disabled={removing}
              onClick={() => void removeCandidates()}
              labelClassName="tabular-nums"
            >
              Delete {plural(candidates.length, 'worktree')}
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  );
}
