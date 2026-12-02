import { expect, test, type Page } from '@playwright/test';
import { openFiles } from './filesFixture';

// The lazy body mounts after the popover's initial focus scan, and its state
// unmounts with it; these pin the shell-owned removal state and the focus
// handoff that keep the menu behaving as its synchronous predecessor did.
async function openWorktreeMenu(page: Page) {
  const emit = await openFiles(page, {
    '/repo': { '': {} },
    '/repo-feature': { '': {} },
  });
  await page.evaluate(() => {
    Object.assign(window.droidex, {
      gitEnvironment: async () => ({
        isRepo: true,
        isGitHub: false,
        repoRoot: '/repo',
        worktreePath: '/repo',
        branch: 'main',
        defaultBranch: 'main',
      }),
      gitBranches: async () => ({ local: [{ name: 'main' }], remote: [] }),
      gitWorktrees: async () => [
        { path: '/repo', isMain: true, bare: false, branch: 'main', isCurrent: true },
        { path: '/repo-feature', isMain: false, bare: false, branch: 'feature', isCurrent: false },
      ],
      gitDiffStat: async () => null,
      githubListPrs: async () => ({ ok: false }),
    });
  });
  await page.getByRole('button', { name: /^repo-chat/ }).click();
  // The right panel renders only for a chat with transcript content.
  emit({
    type: 'session.history',
    appSessionId: 'repo-chat',
    progress: [],
    transcripts: [
      {
        id: 'u1',
        appSessionId: 'repo-chat',
        sourceSessionId: 'repo-chat',
        role: 'primary',
        kind: 'text',
        author: 'user',
        text: 'hello',
        ts: 1000,
      },
    ],
  } as never);
  const trigger = page.getByTitle('Worktrees');
  await expect(trigger).toBeVisible({ timeout: 15000 });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Worktrees' });
  await expect(dialog.getByText('New persistent worktree…')).toBeVisible();
  return dialog;
}

test('focus lands on the first actionable control once the body mounts', async ({ page }) => {
  const dialog = await openWorktreeMenu(page);
  // Focus must be inside the dialog on a control, not on the dialog panel.
  await expect(dialog.locator(':focus')).toHaveCount(1);
  await expect(dialog.getByText('feature', { exact: true }).locator('..')).toBeFocused();
});

test('removal progress survives closing and reopening the menu', async ({ page }) => {
  const dialog = await openWorktreeMenu(page);
  // Park the removal so the spinner state is observable.
  await page.evaluate(() => {
    Object.assign(window.droidex, {
      gitRemoveWorktree: () => new Promise(() => undefined),
    });
  });
  const row = dialog.getByText('feature', { exact: true });
  await row.hover();
  await dialog.getByTitle('Remove worktree').click();
  await dialog.getByTitle('Confirm removal').click();
  await expect(dialog.locator('.animate-spin-slow, [class*="animate-spin"]').first()).toBeVisible();
  // Close via the anchor and reopen: the lazy body unmounts and remounts.
  await page.getByTitle('Worktrees').click();
  await expect(page.getByRole('dialog', { name: 'Worktrees' })).toHaveCount(0);
  await page.getByTitle('Worktrees').click();
  const reopened = page.getByRole('dialog', { name: 'Worktrees' });
  await expect(reopened.getByText('New persistent worktree…')).toBeVisible();
  await expect(reopened.locator('[class*="animate-spin"]').first()).toBeVisible();
});
