import { expect, test } from '@playwright/test';
import { openFiles } from './filesFixture';

const COLORS = ['#c2553b', '#3b7bc2', '#4b9a5a', '#a06bc4', '#c29a3b', '#3ba6a0'];

test('several pictures in a reply are one sideways row that keys and the count open', async ({
  page,
}) => {
  await page.route('https://img.test/*.svg', async (route) => {
    const index = Number(/(\d+)\.svg$/.exec(route.request().url())?.[1]);
    await route.fulfill({
      contentType: 'image/svg+xml',
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500"><rect width="800" height="500" fill="${COLORS[index]}"/></svg>`,
    });
  });
  const emit = await openFiles(page, { '/repo': { '': {} } });
  await page.getByRole('button', { name: /^repo-chat/ }).click();
  emit({
    type: 'event.appended',
    event: {
      id: 'image-row',
      appSessionId: 'repo-chat',
      sourceSessionId: 'repo-chat',
      role: 'primary',
      kind: 'text',
      text: [
        'Six screens.',
        ...COLORS.map(
          (_, index) => `![Screen ${String(index + 1)}](https://img.test/${String(index)}.svg)`,
        ),
      ].join('\n\n'),
      ts: 2,
    },
  });

  const row = page.getByRole('group', { name: '6 images' });
  await expect(row).toBeVisible();
  const first = row.getByRole('button', { name: 'View Screen 1, 1 of 6' });
  const last = row.getByRole('button', { name: 'View Screen 6, 6 of 6' });
  await expect(last.locator('img')).toHaveJSProperty('complete', true);
  const tops = await row
    .getByRole('button')
    .evaluateAll((tiles) => tiles.map((tile) => tile.getBoundingClientRect().top));
  expect(new Set(tops).size).toBe(1);
  await expect(last).not.toBeInViewport({ ratio: 0.9 });

  await first.focus();
  await page.keyboard.press('End');
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport({ ratio: 0.9 });
  await page.keyboard.press('ArrowLeft');
  await expect(row.getByRole('button', { name: 'View Screen 5, 5 of 6' })).toBeFocused();

  await page.getByRole('button', { name: '6 images', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Image: Screen 5' })).toBeVisible();
  await expect(page.getByText('5 of 6', { exact: true })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog', { name: 'Image: Screen 6' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(last).toBeFocused();
});
