import { expect, test } from '@playwright/test';
import type { TranscriptEvent } from '@droidex/protocol';
import { openFiles } from './filesFixture';

// ACP file citations arrive as markdown links to file:// URLs. They are local
// workspace files, not browser pages, so clicking one must open Review.
test('a local file citation link opens the file in Review', async ({ page }) => {
  const emit = await openFiles(page, {
    '/repo': { '': { src: 'directory' }, src: { 'index.ts': 'file' } },
  });
  await page.getByRole('button', { name: /^repo-chat/ }).click();

  const message: TranscriptEvent = {
    id: 'file-citation',
    appSessionId: 'repo-chat',
    sourceSessionId: 'repo-chat',
    role: 'primary',
    kind: 'text',
    text: 'Edited [index.ts](file:///repo/src/index.ts).',
    ts: 2,
  };
  emit({ type: 'event.appended', event: message });

  const citation = page.getByRole('link', { name: 'index.ts' });
  await expect(citation).toBeVisible();
  await citation.click();

  await expect(
    page.getByText('Snapshot of the file on disk when opened', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Preview of src/index.ts', { exact: true })).toBeVisible();
});
