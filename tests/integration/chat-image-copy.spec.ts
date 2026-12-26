import { expect, test } from '@playwright/test';
import type { TranscriptEvent } from '@droidex/protocol';
import { openFiles } from './filesFixture';

const PIXEL_URL = 'https://img.test/pixel.png';
const PIXEL_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

declare global {
  interface Window {
    copiedImages: string[];
  }
}

// Chat copy uses the displayed original URL, never a text URL fallback. The
// browser integration host has no OS clipboard, so the fake desktop boundary
// records exactly what the renderer handed main.
test('copy controls and Cmd/Ctrl+C copy a transcript image in the chat, at full size and in the side panel', async ({
  page,
}) => {
  await page.route(PIXEL_URL, async (route) => {
    await route.fulfill({
      contentType: 'image/png',
      body: Buffer.from(PIXEL_BASE64, 'base64'),
    });
  });
  const emit = await openFiles(page, {
    '/repo': { '': {} },
  });
  await page.evaluate(() => {
    window.copiedImages = [];
    Object.assign(window.droidex, {
      copyImage: async (url: string) => {
        window.copiedImages.push(url);
      },
    });
  });
  await page.getByRole('button', { name: /^repo-chat/ }).click();

  const message: TranscriptEvent = {
    id: 'image-copy',
    appSessionId: 'repo-chat',
    sourceSessionId: 'repo-chat',
    role: 'primary',
    kind: 'text',
    text: `Here is the image.\n\n![pixel](${PIXEL_URL})`,
    ts: 2,
  };
  emit({ type: 'event.appended', event: message });

  const openImage = page.getByRole('button', { name: 'pixel', exact: true });
  await expect(openImage).toBeVisible();
  await openImage.hover();
  await page.getByRole('button', { name: 'Copy pixel', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.copiedImages)).toEqual([PIXEL_URL]);

  await openImage.click();
  const viewer = page.getByRole('dialog', { name: 'Image: pixel' });
  await expect(viewer).toBeVisible();
  await viewer.getByRole('button', { name: 'Copy image', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.copiedImages.length)).toBe(2);

  const primary = await page.evaluate(() =>
    navigator.userAgent.includes('Mac OS X') ? 'Meta' : 'Control',
  );
  await page.keyboard.press(`${primary}+c`);
  await expect.poll(() => page.evaluate(() => window.copiedImages.length)).toBe(3);

  await viewer.getByRole('button', { name: 'Open in side panel' }).click();
  const pane = page.getByRole('region', { name: 'pixel' });
  await pane.getByRole('button', { name: 'Copy image', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.copiedImages.length)).toBe(4);
  await page.keyboard.press(`${primary}+c`);
  await expect.poll(() => page.evaluate(() => window.copiedImages.length)).toBe(5);
  expect(await page.evaluate(() => new Set(window.copiedImages).size)).toBe(1);
});

test('the hover copy control renders in the light theme', async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem(
      'droid-theme',
      JSON.stringify({ mode: 'light', presetId: 'droid' }),
    );
  });
  await page.route(PIXEL_URL, async (route) => {
    await route.fulfill({
      contentType: 'image/png',
      body: Buffer.from(PIXEL_BASE64, 'base64'),
    });
  });
  const emit = await openFiles(page, {
    '/repo': { '': {} },
  });
  await page.getByRole('button', { name: /^repo-chat/ }).click();
  emit({
    type: 'event.appended',
    event: {
      id: 'image-copy-light',
      appSessionId: 'repo-chat',
      sourceSessionId: 'repo-chat',
      role: 'primary',
      kind: 'text',
      text: `![pixel](${PIXEL_URL})`,
      ts: 2,
    },
  });

  const openImage = page.getByRole('button', { name: 'pixel', exact: true });
  await expect(openImage).toBeVisible();
  await openImage.hover();
  await expect(page.getByRole('button', { name: 'Copy pixel', exact: true })).toBeVisible();
  const background = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
  );
  expect(background).toBe('#f8f7f4');
});
