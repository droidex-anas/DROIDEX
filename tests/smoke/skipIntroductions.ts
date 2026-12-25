import type { Page } from '@playwright/test';

/**
 * Has the app count what it would introduce by itself as seen. The Bot's
 * welcome and the announcements come up once nobody has touched the window for
 * a few seconds, which here is in the middle of a test.
 */
export async function skipIntroductions(page: Page): Promise<void> {
  await page.addInitScript(() => {
    // The previews in the page have no storage to write to.
    if (window.top !== window || location.protocol !== 'file:') return;
    for (const id of ['bot-welcome', 'bot', 'suggestions', 'remote-launch'])
      localStorage.setItem(`droid-sidebar-card-seen:${id}`, '1');
  });
}
