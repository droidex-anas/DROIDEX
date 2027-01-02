import { devices, expect, test, type Page } from '@playwright/test';
import type { ClientCommand, ServerEvent } from '@droidex/protocol';
import { sessionSummary } from '../../src/test/sessionSummary';

// The phone renders the desktop's own screens, so a desktop change can break it
// unseen. This opens the main ones at a common phone size and the smallest one and
// looks for what makes a screen unusable there; nobody has to check by hand.
const { userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 13'];
test.use({ userAgent, deviceScaleFactor, isMobile, hasTouch, reducedMotion: 'reduce' });

async function openApp(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem('droid-workspaces', JSON.stringify(['/repo']));
  });
  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      let seq = 0;
      const emit = (event: ServerEvent) => {
        seq += 1;
        socket.send(
          JSON.stringify({
            type: 'events.batch',
            generation: 'phone-test',
            firstSeq: seq,
            lastSeq: seq,
            events: [{ seq, event }],
          }),
        );
      };
      socket.onMessage((message) => {
        const command = JSON.parse(String(message)) as ClientCommand;
        if (command.type === 'connect') emit({ type: 'connection', status: 'connected' });
        if (command.type === 'sessions.list')
          emit({
            type: 'sessions.list',
            sessions: [
              sessionSummary('chat', {
                title: 'Fix the flaky parser test in the nightly build before the release',
                workspaceKind: 'folder',
                updatedAt: Date.now(),
                cwd: '/repo',
              }),
            ],
            earlierSessionsByCwd: {},
            catalogComplete: true,
          });
      });
    },
  );
  await page.goto('/');
}

/** Controls a thumb cannot reach: off the side, under another, or zooming in. */
function brokenControls(page: Page) {
  return page.evaluate(() => {
    const controls = 'button, a[href], input, textarea, select, [role="button"], [contenteditable]';
    const scroller = (element: Element, axis: 'overflowX' | 'overflowY') => {
      for (let node = element.parentElement; node; node = node.parentElement)
        if (/auto|scroll/.test(getComputedStyle(node)[axis])) return node;
    };
    const scrollsSideways = (element: Element) => {
      const row = scroller(element, 'overflowX');
      return row !== undefined && row.scrollWidth > row.clientWidth;
    };
    // A drawer or a full-screen page over the last one covers it on purpose.
    const onItsOwnLayer = (over: Element, under: Element) => {
      let layer = over;
      while (layer.parentElement && !layer.parentElement.contains(under))
        layer = layer.parentElement;
      return layer.getBoundingClientRect().height >= innerHeight * 0.95;
    };
    const broken: string[] = [];
    if (document.documentElement.scrollWidth > innerWidth) broken.push('the page scrolls sideways');
    for (const element of document.querySelectorAll<HTMLElement>(controls)) {
      if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      if (element.closest('[inert], [aria-hidden="true"]')) continue;
      const box = element.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) continue;
      const name = `${element.tagName.toLowerCase()} "${(
        element.getAttribute('aria-label') ??
        element.getAttribute('placeholder') ??
        element.innerText
      ).slice(0, 40)}"`;
      if (element === document.activeElement && box.bottom < 0)
        broken.push(`${name} has focus above the screen`);
      if ((box.left < -1 || box.right > innerWidth + 1) && !scrollsSideways(element))
        broken.push(`${name} runs off the side`);
      const typed = element.matches(
        'input:not([type="checkbox"], [type="radio"], [type="range"], [type="file"]), textarea, [contenteditable]',
      );
      if (typed && Number.parseFloat(getComputedStyle(element).fontSize) < 16)
        broken.push(`${name} is under 16px, so tapping it zooms the page`);
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const list = scroller(element, 'overflowY')?.getBoundingClientRect();
      if (list && (y < list.top || y > list.bottom)) continue;
      const over = document.elementFromPoint(x, y)?.closest(controls);
      if (
        over &&
        !over.contains(element) &&
        !element.contains(over) &&
        !onItsOwnLayer(over, element)
      )
        broken.push(`${name} is under another control`);
    }
    return broken;
  });
}

/** Polls, since a drawer or a page may still be sliding in. */
function expectUsable(page: Page, screen: string) {
  return expect.soft
    .poll(() => brokenControls(page), { message: screen, timeout: 3000 })
    .toEqual([]);
}

async function openFromSidebar(page: Page, name: string) {
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('button', { name, exact: true }).first().click();
}

const SETTINGS = ['General', 'Appearance', 'Connections', 'MCP servers', 'Archived chats'];

for (const size of [
  { width: 390, height: 664 },
  { width: 320, height: 568 },
]) {
  test.describe(`${String(size.width)}px wide`, () => {
    test.use({ viewport: size });

    test('new chat, the sidebar and a chat', async ({ page }) => {
      await openApp(page);
      await expect(page.getByRole('textbox').first()).toBeVisible();
      await expectUsable(page, 'New chat');
      await page.getByRole('button', { name: 'Open navigation' }).click();
      const chat = page.getByText(/^Fix the flaky parser test/).first();
      await expect(chat).toBeVisible();
      await expectUsable(page, 'Sidebar');
      await chat.click();
      await expect(page.getByRole('textbox').first()).toBeVisible();
      await expectUsable(page, 'Chat');
    });

    for (const name of ['Automations', 'Library'])
      test(name, async ({ page }) => {
        await openApp(page);
        await openFromSidebar(page, name);
        await expect(page.getByRole('heading', { name }).first()).toBeVisible();
        await expectUsable(page, name);
      });

    test('a sheet that opens on its first field', async ({ page }) => {
      await openApp(page);
      await openFromSidebar(page, 'New project');
      await expect(page.getByRole('dialog', { name: 'New project' })).toBeVisible();
      await expect(page.getByLabel('Name', { exact: true })).toBeFocused();
      await expectUsable(page, 'New project');
    });

    test('settings', async ({ page }) => {
      await openApp(page);
      await openFromSidebar(page, 'Settings');
      for (const name of SETTINGS) {
        await page.getByRole('button', { name, exact: true }).first().click();
        await expect(page.getByRole('heading', { name, level: 1, exact: true })).toBeVisible();
        await expectUsable(page, name);
        await page.getByRole('button', { name: 'Back to settings' }).click();
      }
    });
  });
}
