import { useRef, useState } from 'react';
import { Trash } from '@droidex/icons';
import { isWorktreeInUse, removeGitWorktree, worktreeName } from '../lib/git';
import { toast } from '../lib/toast';
import {
  safeTemporaryWorktrees,
  temporaryWorktreeIsSafe,
  temporaryWorktreeStillEligible,
} from '../lib/worktreeCleanup';
import { reanchorSessionsForWorktreeRemoval } from '../lib/commands';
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

  // Re-check at the moment of deletion: a terminal or agent may have started
  // work after the scan that opened this dialog.
  const stillSafeAndUnused = async (candidate: TemporaryWorktreeCandidate): Promise<boolean> => {
    const activeCwds = getSessionCwds();
    if (isWorktreeInUse(candidate.path, activeCwds)) return false;
    if (!(await temporaryWorktreeStillEligible(candidate, activeCwds))) return false;
    return temporaryWorktreeIsSafe(candidate);
  };

  const removeCandidates = async () => {
    const requested = candidates ?? [];
    if (requested.length === 0 || removing) return;
    setRemoving(true);
    let removed = 0;
    let skipped = 0;
    let failed = 0;
    try {
      for (const candidate of requested) {
        if (!(await stillSafeAndUnused(candidate))) {
          skipped += 1;
          continue;
        }
        try {
          // The sidecar releases only settled warm runtimes and refuses active
          // ownership. Successful re-anchoring is therefore admission to delete.
          await reanchorSessionsForWorktreeRemoval(candidate.path, candidate.repositoryRoot);
        } catch {
          skipped += 1;
          continue;
        }
        if (!(await stillSafeAndUnused(candidate))) {
          skipped += 1;
          continue;
        }
        const result = await removeGitWorktree(candidate.repositoryRoot, {
          path: candidate.path,
          force: false,
        });
        if (result.ok) removed += 1;
        else failed += 1;
      }

      if (removed > 0) toast.success(`Deleted ${plural(removed, 'finished temporary worktree')}.`);
      if (skipped > 0) toast.info(`${plural(skipped, 'worktree')} now has work or an active chat.`);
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
            <p className="text-body-strong text-secondary">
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
            >
              Delete {plural(candidates.length, 'worktree')}
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  );
}
