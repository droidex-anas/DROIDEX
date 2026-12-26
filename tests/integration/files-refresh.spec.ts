import { expect, test, type Page } from '@playwright/test';
import { sessionSummary } from '../../src/test/sessionSummary';
import { openFiles, showFiles } from './filesFixture';

const refresh = (page: Page) => page.getByRole('button', { name: 'Refresh files' }).click();

for (const target of ['file', 'root'] as const) {
  test(`a settled stale preview cannot replace another ${target}`, async ({ page }) => {
    const emit = await openFiles(page, {
      '/repo': { '': { 'notes.txt': 'file', 'other.txt': 'file' } },
      '/other': { '': { 'other.txt': 'file' } },
    });
    const disk = await page.evaluateHandle((target) => {
      const disk = { hold: false, reads: 0, release: async () => {} };
      Object.assign(window.droidex, {
        filesPreview: (root: string, relative: string) => {
          disk.reads += 1;
          const held = disk.hold;
          disk.hold = false;
          let resume = () => {};
          const gate = held
            ? new Promise<void>((resolve) => {
                resume = resolve;
              })
            : Promise.resolve();
          const response = gate.then(() => {
            return {
              category: 'text',
              previewable: true,
              text: held ? `Stale ${target} refresh` : `${root}/${relative}`,
              totalSize: 20,
              sizeCapBytes: 250_000,
            };
          });
          if (held)
            disk.release = async () => {
              resume();
              await response;
              await new Promise((resolve) => setTimeout(resolve, 0));
              await new Promise<void>((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
              );
            };
          return response;
        },
      });
      return disk;
    }, target);
    const tree = await showFiles(page, 'repo-chat');
    await tree.getByRole('treeitem', { name: 'notes.txt' }).click();
    await expect(page.getByText('/repo/notes.txt', { exact: true })).toBeVisible();
    const reads = await disk.evaluate((disk) => {
      disk.hold = true;
      return disk.reads;
    });
    await refresh(page);
    await expect.poll(() => disk.evaluate((disk) => disk.reads)).toBe(reads + 1);
    if (target === 'root') {
      emit({
        type: 'session.updated',
        session: sessionSummary('repo-chat', { cwd: '/other', updatedAt: 9 }),
      });
    } else {
      await tree.getByRole('treeitem', { name: 'other.txt' }).click();
    }
    const text = target === 'root' ? '/other/other.txt' : '/repo/other.txt';
    if (target === 'root') await tree.getByRole('treeitem', { name: 'other.txt' }).click();
    await expect(page.getByText(text, { exact: true })).toBeVisible();
    await disk.evaluate((disk) => disk.release());
    await expect(page.getByText(text, { exact: true })).toBeVisible();
    await expect(page.getByText(`Stale ${target} refresh`, { exact: true })).toHaveCount(0);
  });
}

test('a refresh that settles after the workspace moves cannot replace its files', async ({
  page,
}) => {
  const emit = await openFiles(page, {
    '/repo': { '': { 'repo.md': 'file' } },
    '/other': { '': { 'other.md': 'file' } },
  });
  const tree = await showFiles(page, 'repo-chat');
  await expect(tree.getByRole('treeitem')).toHaveText(['repo.md']);

  await page.evaluate(() => {
    window.filesDisk['/repo'][''] = { 'stale.md': 'file' };
    window.filesHeld.push('/repo:');
  });
  const repoListings = await page.evaluate(
    () => window.filesListCalls.filter((call) => call === '/repo:').length,
  );
  await refresh(page);
  await expect
    .poll(() =>
      page.evaluate(() => window.filesListCalls.filter((call) => call === '/repo:').length),
    )
    .toBe(repoListings + 1);
  emit({
    type: 'session.updated',
    session: sessionSummary('repo-chat', { cwd: '/other', updatedAt: 9 }),
  });
  await expect(tree.getByRole('treeitem')).toHaveText(['other.md']);

  await page.evaluate(() => window.releaseFiles());
  await expect(tree.getByRole('treeitem')).toHaveText(['other.md']);
});
