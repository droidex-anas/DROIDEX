import { Folder } from '@droidex/icons';
import { WorktreeMenu } from './WorktreeMenu';
import { Row } from '../ui/Row';
import { DiffStat } from './DiffStat';
import { BranchMenu } from './BranchMenu';
import { GitActionsBar } from './GitActionsBar';
import { GithubSetupCard } from './GithubSetupCard';
import { openCodebase } from '../EditorOpenMenu';
import { prKind } from '../../lib/github';
import type {
  DiffStatMode,
  GitBranchList,
  GitDiffStat,
  GitEnvironment,
  GitWorktree,
  GithubAvailability,
  PullRequest,
} from '../../types/vcs';
import type { GithubSetupAction } from '../../hooks/useGithubSetup';

function basename(value: string): string {
  return value.split(/[\\/]/).filter(Boolean).pop() ?? '';
}

export function EnvironmentSection({
  cwd,
  env,
  branches,
  worktrees,
  diffStat,
  diffMode,
  onDiffModeChange,
  refresh,
  live,
  githubAvailability,
  githubAction,
  githubError,
  githubManualGuideOpened,
  githubAuthCode,
  githubAuthPopoverOpen,
  githubReady,
  onGithubSetupAction,
  onShowGithubAuthPrompt,
  onCloseGithubAuthPrompt,
  onCancelGithubAuthentication,
  pr,
  appSessionId,
  onOpenPr,
  onOpenReview,
  onPrCreated,
}: {
  cwd: string;
  env: GitEnvironment | null;
  branches: GitBranchList | null;
  worktrees: GitWorktree[];
  diffStat: GitDiffStat | null;
  diffMode: DiffStatMode;
  onDiffModeChange: (mode: DiffStatMode) => void;
  refresh: () => void;
  live: boolean;
  githubAvailability: GithubAvailability | null;
  githubAction: GithubSetupAction;
  githubError: string | null;
  githubManualGuideOpened: boolean;
  githubAuthCode: string | null;
  githubAuthPopoverOpen: boolean;
  githubReady: boolean;
  onGithubSetupAction: () => void;
  onShowGithubAuthPrompt: () => void;
  onCloseGithubAuthPrompt: () => void;
  onCancelGithubAuthentication: () => void;
  pr: PullRequest | null;
  appSessionId?: string;
  onOpenPr: () => void;
  onOpenReview: () => void;
  onPrCreated?: () => void;
}) {
  const location = basename(env?.repoRoot ?? env?.worktreePath ?? cwd) || 'No folder';
  const isRepo = !!env?.isRepo;
  const isGitHub = !!env?.isGitHub;

  return (
    <div>
      <Row
        icon={<Folder className="size-icon-md" />}
        label={location}
        title={env?.repoRoot ?? cwd}
        onClick={() => {
          openCodebase(cwd);
        }}
      />

      {!env ? (
        // env is null until the first fetch for this cwd resolves (it is
        // cleared on every cwd switch), so a null env means "loading", not
        // "not a repo"; reserve the four repo-row slots so settling never shifts.
        <div
          role="status"
          aria-label="Loading repository details"
          className="skeleton-delayed space-y-1 py-1"
        >
          {(['w-24', 'w-32', 'w-28', 'w-20'] as const).map((width) => (
            <div key={width} className="flex items-center gap-2.5 px-3 py-2 text-body">
              <div className="skeleton-block size-4 shrink-0" aria-hidden="true" />
              <div className={`skeleton-block h-3 ${width}`} aria-hidden="true" />
            </div>
          ))}
        </div>
      ) : !isRepo ? (
        <div className="px-3 py-1.5 text-caption text-muted">Not a git repository</div>
      ) : (
        <>
          <DiffStat
            stat={diffStat}
            mode={diffMode}
            baseRef={env.base ?? env.defaultRef}
            onModeChange={onDiffModeChange}
            onOpenReview={onOpenReview}
          />
          <WorktreeMenu
            cwd={cwd}
            env={env}
            worktrees={worktrees}
            branches={branches}
            onChanged={refresh}
          />
          <BranchMenu cwd={cwd} env={env} branches={branches} live={live} onChanged={refresh} />
          <GitActionsBar
            cwd={cwd}
            env={env}
            branches={branches}
            isGitHub={isGitHub}
            githubReady={githubReady}
            hasPr={githubReady && !!pr && (prKind(pr) === 'open' || prKind(pr) === 'draft')}
            pr={pr}
            appSessionId={appSessionId}
            onOpenPr={onOpenPr}
            onChanged={refresh}
            onPrCreated={onPrCreated}
          />

          {isGitHub && (
            <GithubSetupCard
              availability={githubAvailability}
              action={githubAction}
              error={githubError}
              manualGuideOpened={githubManualGuideOpened}
              authCode={githubAuthCode}
              isAuthPopoverOpen={githubAuthPopoverOpen}
              onPrimaryAction={onGithubSetupAction}
              onShowAuthPrompt={onShowGithubAuthPrompt}
              onCloseAuthPrompt={onCloseGithubAuthPrompt}
              onCancelAuthentication={onCancelGithubAuthentication}
            />
          )}
        </>
      )}
    </div>
  );
}
