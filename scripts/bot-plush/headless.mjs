// Opens the renderer in headless Chromium on the real GPU, with this folder served from memory.
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const HERE = dirname(fileURLToPath(import.meta.url));

export async function openPlush() {
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=metal'] });
  const page = await browser.newPage();
  await page.route('http://plush.local/**', async (route) => {
    const name = basename(new URL(route.request().url()).pathname);
    if (name === 'blank') {
      await route.fulfill({ contentType: 'text/html', body: '<!doctype html>' });
      return;
    }
    await route.fulfill({
      contentType: 'text/javascript',
      body: await readFile(join(HERE, name)),
    });
  });
  await page.goto('http://plush.local/blank');
  return { browser, page };
}
