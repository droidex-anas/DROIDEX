import { AutoFixPr } from '../AutoFixPr';
import { useEffect, useState } from 'react';
import { ArrowUp, GitPullRequestCreate, ChevronRight, GitCommit } from '@droidex/icons';
import { PrStateIcon } from './GithubIcons';
import { Button } from '../ui/Button';
import { Row } from '../ui/Row';
import { CommitSheet } from './CommitSheet';
import { CreatePrSheet } from './CreatePrSheet';
import { gitPush } from '../../lib/git';
import { toast } from '../../lib/toast';
import { prKind } from '../../lib/github';
import {
  canRenderPrSheet,
  reconcileGitActionSheet,
  type GitActionSheet,
} from '../../lib/gitActionVisibility';
import type { GitBranchList, GitEnvironment, PullRequest } from '../../types/vcs';

// Git actions in the section's row language: "Commit or push" opens the commit
// sheet and carries a trailing ↑N pill as the one-click push while ahead;
// "Create pull request" opens the PR sheet when the branch has none yet.
export function GitActionsBar({
  cwd,
  env,
  branches,
  isGitHub,
  githubReady,
  hasPr,
  pr,
  appSessionId,
  onOpenPr,
  onChanged,
  onPrCreated,
}: {
  cwd: string;
  env: GitEnvironment | null;
  branches: GitBranchList | null;
  isGitHub: boolean;
  githubReady: boolean;
  hasPr: boolean;
  pr: PullRequest | null;
  appSessionId?: string;
  onOpenPr: () => void;
  onChanged: () => void;
  onPrCreated?: () => void;
}) {
  const [sheet, setSheet] = useState<GitActionSheet>('none');
  const [pushing, setPushing] = useState(false);

  useEffect(() => {
    setSheet((current) =>
      reconcileGitActionSheet(current, isGitHub, githubReady, hasPr, !!env?.detached),
    );
  }, [isGitHub, githubReady, hasPr, env?.detached]);

  const toggle = (next: GitActionSheet) => {
    setSheet((cur) => (cur === next ? 'none' : next));
  };

  const doPush = async () => {
    if (pushing) return;
    setPushing(true);
    try {
      const res = await gitPush(cwd, { setUpstream: !env?.upstream });
      if (res.ok) toast.success('Pushed to remote');
      else if (res.reason === 'detached') toast.error('Detached HEAD — checkout a branch first');
      else toast.error(res.message ?? 'Push failed');
      onChanged();
    } catch {
      toast.error('Push failed');
    } finally {
      setPushing(false);
    }
  };

  // Git only reports ahead/behind once the branch has an upstream, so a
  // branch that was never pushed reads ahead=0 — yet it is still publishable:
  // the push sets the upstream (doPush passes setUpstream). With no remote
  // configured there is nowhere to push, so the pill stays hidden.
  const aheadCount = env?.ahead ?? 0;
  const publishable =
    !!env && (aheadCount > 0 || (!env.detached && !env.upstream && (env.remotes?.length ?? 0) > 0));
  let pushLabel = 'Push branch and set upstream';
  if (env?.detached) pushLabel = 'Detached HEAD — checkout a branch first';
  else if (aheadCount > 0)
    pushLabel = `Push ${String(aheadCount)} commit${aheadCount === 1 ? '' : 's'}`;

  return (
    <div>
      <div
        className={`group flex items-center rounded-md transition-colors ${
          sheet === 'commit' ? 'bg-active' : 'hover:bg-elevated'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            toggle('commit');
          }}
          title="Commit or push"
          aria-expanded={sheet === 'commit'}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-l-md px-3 py-2 text-left"
        >
          <span className="flex size-icon-md shrink-0 items-center justify-center text-muted transition-colors group-hover:text-secondary">
            <GitCommit className="size-icon-md" />
          </span>
          <span className="min-w-0 flex-1 truncate text-body text-primary">Commit or push</span>
        </button>
        {publishable && (
          <Button
            variant="secondary"
            size="sm"
            shape="round"
            className="mr-1.5"
            icon={ArrowUp}
            loading={pushing}
            disabled={pushing || !!env.detached}
            title={pushLabel}
            aria-label={pushLabel}
            labelClassName="tabular-nums"
            onClick={() => void doPush()}
          >
            {aheadCount > 0 ? String(aheadCount) : 'Push'}
          </Button>
        )}
      </div>

      {sheet === 'commit' && (
        <div className="pt-1.5">
          <CommitSheet
            cwd={cwd}
            onDone={() => {
              setSheet('none');
              onChanged();
            }}
          />
        </div>
      )}

      {/* The PR row and the create action share one slot, so detection
          resolving swaps the label in place instead of pushing the panel
          down by a row. Only an open (or draft) PR takes the slot — a merged
          or closed detection leaves the create action available. */}
      {githubReady && hasPr && pr ? (
        <>
          <Row
            icon={<PrStateIcon kind={prKind(pr)} size={16} checks={pr.checks} />}
            label={`#${String(pr.number)} ${pr.title}`}
            labelClassName="tabular-nums"
            title={`${pr.title} — view checks and comments`}
            onClick={onOpenPr}
            trailing={
              <ChevronRight className="size-icon-sm text-muted/60 transition-colors group-hover:text-secondary" />
            }
          />
          {appSessionId && <AutoFixPr surface="panel" appSessionId={appSessionId} pr={pr} />}
        </>
      ) : (
        isGitHub &&
        githubReady &&
        !env?.detached && (
          <Row
            icon={<GitPullRequestCreate className="size-icon-md" />}
            label="Create pull request"
            active={sheet === 'pr'}
            aria-expanded={sheet === 'pr'}
            onClick={() => {
              toggle('pr');
            }}
          />
        )
      )}
      {canRenderPrSheet(sheet, isGitHub, githubReady, hasPr, !!env?.detached) && (
        <div className="pt-1.5">
          <CreatePrSheet
            cwd={cwd}
            env={env}
            branches={branches}
            onCreated={onPrCreated}
            onDone={() => {
              setSheet('none');
              onChanged();
            }}
          />
        </div>
      )}
    </div>
  );
}
