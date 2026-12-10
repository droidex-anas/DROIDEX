import { FolderOpen, GitPullRequest } from '@droidex/icons';
import { Button } from '../../../components/ui/Button';
import { EmptyState } from '../../../components/ui/EmptyState';
import { Page, PageHeader } from '../../../components/ui/Page';
import { GithubAuthPromptContent } from '../../../components/environment/GithubSetupCard';
import { useGithubAuthCodeCopy } from '../../../hooks/useGithubAuthCodeCopy';
import { useStoreDispatch } from '../../../hooks/useStore';
import type { GithubSetupController } from '../../../hooks/useGithubSetup';
import { pickDirectory } from '../../../lib/desktop';

function setupActionLabel(setup: GithubSetupController): string {
  if (setup.action === 'installing') return 'Installing…';
  if (setup.action === 'authenticating') return 'Waiting for GitHub…';
  if (setup.availability?.installed) return 'Sign in to GitHub';
  if (setup.availability?.installMethod === 'manual' && setup.manualGuideOpened) {
    return 'Check installation';
  }
  return 'Install GitHub CLI';
}

function setupEmptyCopy(setup: GithubSetupController): string {
  if (setup.authCode) return 'GitHub is waiting for the one-time code shown here.';
  if (setup.availability?.installed) return 'Sign in through GitHub CLI to load pull requests.';
  return 'Install GitHub CLI to load pull requests.';
}

function PrGithubSetupEmpty({ setup }: { setup: GithubSetupController }) {
  const authCodeCopy = useGithubAuthCodeCopy(setup.authCode);
  const busy = setup.action !== 'idle' && !setup.authCode;
  const canCancel =
    setup.action === 'authenticating' ||
    (setup.action === 'installing' && setup.availability?.installMethod !== 'manual');
  return (
    <EmptyState icon={GitPullRequest} title="Connect GitHub" description={setupEmptyCopy(setup)}>
      {setup.error && (
        <p aria-live="polite" className="mb-4 max-w-sm text-caption text-danger">
          {setup.error}
        </p>
      )}
      {setup.authCode ? (
        <div className="w-full max-w-sm text-left">
          <GithubAuthPromptContent
            code={setup.authCode}
            copied={authCodeCopy.copied}
            copyFailed={authCodeCopy.copyFailed}
            onCopy={() => void authCodeCopy.copyCode()}
            onCancel={() => {
              setup.closeAuthPrompt();
              setup.cancelAuthentication();
            }}
          />
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <Button variant="secondary" disabled={busy} onClick={setup.runPrimaryAction}>
            {setupActionLabel(setup)}
          </Button>
          {canCancel && (
            <Button variant="ghost" onClick={setup.cancelAuthentication}>
              {setup.action === 'installing' ? 'Cancel installation' : 'Cancel sign-in'}
            </Button>
          )}
        </div>
      )}
    </EmptyState>
  );
}

function PrNoWorkspaceEmpty() {
  const dispatch = useStoreDispatch();

  const openWorkspace = async () => {
    const nextCwd = await pickDirectory();
    if (!nextCwd) return;
    dispatch({ type: 'ADD_WORKSPACE', cwd: nextCwd });
    // The previously selected number belongs to the old repository, so the new
    // workspace opens with nothing selected.
    dispatch({ type: 'OPEN_PULL_REQUESTS', cwd: nextCwd, number: null });
  };

  return (
    <EmptyState
      icon={FolderOpen}
      title="No workspace open"
      description="Open a workspace to see its pull requests."
    >
      <Button
        variant="secondary"
        onClick={() => {
          void openWorkspace();
        }}
      >
        Open workspace
      </Button>
    </EmptyState>
  );
}

// The view owns the GitHub setup controller, because the same readiness gates
// the pull request list: a second controller here would sign in without ever
// unblocking it.
export function PrWorkspaceEmpty({
  cwd,
  setup,
}: {
  cwd: string | null;
  setup: GithubSetupController;
}) {
  const needsSetup = Boolean(setup.availability) && !setup.isReady;
  // Still checking GitHub: the inbox usually follows, with its title at the
  // left edge, so a framed title here would jump sideways a moment later.
  if (cwd && !needsSetup) {
    return (
      <div className="flex h-full min-h-0 flex-1 items-center justify-center px-8">
        <p className="text-body text-muted">Loading pull requests…</p>
      </div>
    );
  }
  return (
    <Page measure="wide">
      <PageHeader title="Pull requests" />
      {cwd ? <PrGithubSetupEmpty setup={setup} /> : <PrNoWorkspaceEmpty />}
    </Page>
  );
}
