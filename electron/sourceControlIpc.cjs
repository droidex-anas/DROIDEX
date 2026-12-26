const { repoStatus, probeRepoRoot } = require('./gitRepository.cjs');
const gitEnvironment = require('./gitEnvironment.cjs');
const gitBranches = require('./gitBranches.cjs');
const gitWorktrees = require('./gitWorktrees.cjs');
const gitDiff = require('./gitDiff.cjs');
const gitSync = require('./gitSync.cjs');
const githubVcs = require('./github.cjs');
const githubPrConversation = require('./githubPrConversation.cjs');
const editorApps = require('./editorApps.cjs');
const { macAppIcon } = require('./macAppIcons.cjs');
const { openProject } = require('./projectLauncher.cjs');

async function withPrWorkspace(dir, failureShape, operation) {
  if (typeof dir !== 'string' || !dir.trim())
    return { ok: false, reason: 'invalid', ...failureShape };
  // PR numbers are repository-local, so operations refresh the root instead
  // of reusing a seconds-old answer after a workspace symlink is retargeted.
  const probe = await probeRepoRoot(dir, { refresh: true });
  if (!probe.root) {
    if (!probe.notRepository) {
      return {
        ok: false,
        reason: 'repository_lookup_failed',
        message: probe.lookupError ?? 'Could not inspect the git repository.',
        ...failureShape,
      };
    }
    return {
      ok: false,
      reason: 'not_repository',
      message: 'Not a git repository.',
      ...failureShape,
    };
  }
  return operation(probe.root);
}

function registerSourceControlIpc({ desktopIpc }) {
  const handlePr = (channel, failureShape, operation) => {
    desktopIpc.handle(channel, (payload) =>
      withPrWorkspace(payload?.dir, failureShape, (root) => operation(root, payload.options)),
    );
  };

  desktopIpc.handle('repo-status', ({ dir }) => {
    return repoStatus(dir);
  });
  desktopIpc.handle('list-editors', () => {
    return editorApps.listEditors();
  });
  desktopIpc.handle('editor-icon', ({ editor }) => {
    return editorApps.editorIcon(editor);
  });
  desktopIpc.handle('mac-app-icon', ({ bundleId, name }) => {
    return macAppIcon({ bundleId: String(bundleId ?? ''), name: String(name) });
  });
  desktopIpc.handle('open-project', ({ dir, editor, target }) => {
    return openProject(dir, editor, target);
  });

  desktopIpc.handle('git-environment', ({ dir }) => {
    return gitEnvironment.environment(dir);
  });
  desktopIpc.handle('git-branches', ({ dir }) => {
    return gitBranches.branches(dir);
  });
  desktopIpc.handle('git-worktrees', ({ dir, options }) => {
    return gitWorktrees.worktrees(dir, { live: options?.live === true });
  });
  desktopIpc.handle('git-worktree-cleanup-safety', ({ dir }) => {
    return gitEnvironment.worktreeCleanupSafety(dir);
  });
  desktopIpc.handle('git-diff-stat', ({ dir, options }) => {
    return gitDiff.diffStat(dir, options);
  });
  desktopIpc.handle('git-diff-files', ({ dir, options }) => {
    return gitDiff.diffFiles(dir, options);
  });
  desktopIpc.handle('git-file-diff', ({ dir, options }) => {
    return gitDiff.fileDiff(dir, options);
  });
  desktopIpc.handle('git-mark-turn-start', ({ dir, ownerId }) => {
    return gitDiff.markTurnStart(dir, ownerId);
  });
  desktopIpc.handle('git-adopt-turn-baseline', ({ dir, clientRef, appSessionId }) => {
    return gitDiff.adoptTurnBaseline(dir, clientRef, appSessionId);
  });
  desktopIpc.handle('git-create-branch', ({ dir, options }) => {
    return gitBranches.createBranch(dir, options);
  });
  desktopIpc.handle('git-checkout', ({ dir, options }) => {
    return gitBranches.checkout(dir, options);
  });
  desktopIpc.handle('git-create-worktree', ({ dir, options }) => {
    return gitWorktrees.createWorktree(dir, options);
  });
  desktopIpc.handle('git-remove-worktree', ({ dir, options }) => {
    return gitWorktrees.removeWorktree(dir, options);
  });
  desktopIpc.handle('git-commit', ({ dir, options }) => {
    return gitSync.commit(dir, options);
  });
  desktopIpc.handle('git-push', ({ dir, options }) => {
    return gitSync.push(dir, options);
  });
  desktopIpc.handle('git-fetch', ({ dir }) => {
    return gitSync.fetchRemotes(dir);
  });

  desktopIpc.handle('github-available', () => {
    return githubVcs.available();
  });
  desktopIpc.handle('github-install', () => {
    return githubVcs.install();
  });
  desktopIpc.handle('github-authenticate', (_payload, sender) => {
    return githubVcs.authenticate({
      onDeviceCode: (code) => {
        if (!sender.isDestroyed()) sender.send('github-auth-code', { code });
      },
    });
  });
  desktopIpc.handle('github-cancel-setup', () => {
    githubVcs.cancelSetup();
    return { ok: true };
  });
  handlePr('github-detect-pr', { pr: null }, (root, options) => githubVcs.detectPr(root, options));
  handlePr('github-list-prs', { viewerLogin: null, prs: [] }, (root, options) =>
    githubVcs.listPrs(root, options),
  );
  handlePr('github-view-pr', { pr: null }, (root, options) => githubVcs.viewPr(root, options));
  handlePr('github-pr-diff', { diff: '' }, (root, options) => githubVcs.prDiff(root, options));
  handlePr('github-pr-checks', { checks: [] }, (root, options) =>
    githubVcs.prChecks(root, options),
  );
  handlePr('github-pr-comments', { comments: [] }, (root, options) =>
    githubPrConversation.prComments(root, options),
  );
  handlePr('github-create-pr', {}, (root, options) => githubVcs.createPr(root, options));
  handlePr('github-post-comment', {}, (root, options) => githubVcs.postComment(root, options));
  handlePr('github-merge-pr', {}, (root, options) => githubVcs.mergePr(root, options));
}

module.exports = { registerSourceControlIpc };
