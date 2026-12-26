import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ServerEvent, SessionSummary, SuggestionSettings } from '@droidex/protocol';

const appUrl = process.env.DROIDEX_TEST_URL || '/';

const session: SessionSummary = {
  appSessionId: 'menu-target',
  provider: 'droid',
  providerSessionId: 'menu-target-provider',
  sessionPurpose: 'chat',
  interactionMode: 'auto',
  role: 'primary',
  title: 'Review the sidebar menus',
  goal: 'Move the sidebar menus onto the design system',
  cwd: '/repo',
  workspaceKind: 'git',
  autonomy: 'medium',
  phase: 'completed',
  features: [],
  tokensIn: 0,
  tokensOut: 0,
  contextTokens: 0,
  createdAt: Date.now(),
  updatedAt: Date.now(),
};

// The one session the chat list needs, over a mocked bridge: the sidebar draws
// from the session list, which only a connected sidecar provides.
async function sessionBridge(
  page: Page,
  sessions: SessionSummary[],
  onConnect: ServerEvent[] = [],
): Promise<void> {
  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      let sequence = 0;
      const emit = (event: ServerEvent) => {
        sequence += 1;
        socket.send(
          JSON.stringify({
            type: 'events.batch',
            generation: 'sidebar-menu-test',
            firstSeq: sequence,
            lastSeq: sequence,
            events: [{ seq: sequence, event }],
          }),
        );
      };
      socket.onMessage((message) => {
        if (typeof message !== 'string') return;
        const command: unknown = JSON.parse(message);
        if (typeof command !== 'object' || command === null || !('type' in command)) return;
        if (command.type === 'connect') {
          emit({ type: 'connection', status: 'connected' });
          onConnect.forEach(emit);
        }
        if (command.type === 'sessions.list') {
          emit({ type: 'sessions.list', sessions });
        }
      });
    },
  );
}

test.describe('app keyboard shortcuts', () => {
  test('opens, selects, closes and restores tabs over the mocked bridge', async ({ page }) => {
    await sessionBridge(page, []);
    await page.goto(appUrl);
    const primary = await page.evaluate(() =>
      navigator.userAgent.includes('Mac OS X') ? 'Meta' : 'Control',
    );
    const tabs = page.getByRole('tablist', { name: 'Tabs', exact: true }).getByRole('tab');
    await expect(page.getByRole('textbox', { name: 'Prompt' })).toBeVisible();
    await expect(tabs).toHaveCount(0);

    await page.keyboard.press(`${primary}+t`);
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press(`${primary}+1`);
    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press(`${primary}+Shift+]`);
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('button', { name: 'Automations', exact: true }).click();
    await expect(tabs.nth(1)).toContainText('Automations');
    await page.keyboard.press(`${primary}+w`);
    await expect(tabs).toHaveCount(0);
    await page.keyboard.press(`${primary}+Shift+t`);
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(tabs.nth(1)).toContainText('Automations');
  });
});

// The palette is a centred dialog on the z-dialog layer: its backdrop darkens
// the window without a blur, focus starts in the search field and stays inside,
// and Escape closes it through the shared layer stack.
test('the command palette is a centred dialog that keeps focus inside', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(appUrl);

  // The primary modifier follows the platform the renderer reports.
  const primary = await page.evaluate(() =>
    navigator.userAgent.includes('Mac OS X') ? 'Meta' : 'Control',
  );
  await page.keyboard.press(`${primary}+k`);
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  const search = page.getByRole('textbox', { name: 'Command palette' });
  await expect(palette).toBeVisible();
  await expect(search).toBeFocused();

  const box = (await palette.boundingBox())!;
  expect(box.y + box.height / 2).toBeCloseTo(400, -1);

  // Tab walks the dialog's own controls, never out into the page behind it.
  for (let step = 0; step < 3; step += 1) {
    await page.keyboard.press('Tab');
    const inside = await palette.evaluate((panel) => panel.contains(document.activeElement));
    expect(inside).toBe(true);
  }

  await search.fill('settings');
  await expect(palette.getByText('Settings', { exact: true })).toBeVisible();
  await expect(palette.getByText('New Tab', { exact: true })).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
});

// Each row runs what it names: a palette row that only closes the palette
// reads as a broken command.
test('command palette rows create shell and terminal tabs', async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('droid-workspaces', JSON.stringify(['/repo']));
  });
  await sessionBridge(page, [session]);
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(appUrl);
  const primary = await page.evaluate(() =>
    navigator.userAgent.includes('Mac OS X') ? 'Meta' : 'Control',
  );
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  const runCommand = async (label: string) => {
    await page.keyboard.press(`${primary}+k`);
    await palette.getByText(label, { exact: true }).click();
    await expect(palette).toHaveCount(0);
  };
  await page.getByTestId('session-row').click();

  await page.keyboard.press(`${primary}+k`);
  await expect(palette.getByRole('group', { name: 'Commands' }).getByRole('button')).toHaveText([
    /^New Tab/,
    /^New Terminal/,
    /^New Doc/,
    /^Import Session/,
    /^Pull Requests/,
    /^Settings/,
  ]);
  await page.keyboard.press('Escape');

  const tabs = page.getByRole('tablist', { name: 'Tabs', exact: true }).getByRole('tab');
  await runCommand('New Tab');
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.nth(1)).toContainText('New chat');
  await page.keyboard.press(`${primary}+k`);
  await expect(palette.getByText('New Tab', { exact: true })).toBeVisible();
  await expect(palette.getByText('New Terminal', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.keyboard.press(`${primary}+1`);
  const utilityTabs = page.getByRole('tablist', { name: 'Open utility tools' }).getByRole('tab');
  await runCommand('New Terminal');
  await expect(utilityTabs.filter({ hasText: 'Terminal' })).toHaveCount(1);
  // Ctrl+K belongs to the shell while terminal input is focused. Move focus to
  // the terminal tab before testing the palette command itself.
  await utilityTabs.filter({ hasText: 'Terminal' }).first().click();
  await runCommand('New Terminal');
  await expect(utilityTabs.filter({ hasText: 'Terminal' })).toHaveCount(2);
});

test('Enter runs the palette command without reopening chat search', async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('droid-workspaces', JSON.stringify(['/repo']));
  });
  await sessionBridge(page, [session]);
  await page.goto(appUrl);

  const searchLabel = 'Search chats, messages, and PRs';
  const chatSearch = page.getByRole('dialog', {
    name: 'Search chats, messages, PRs, or paste a session ID',
  });
  await page.getByRole('button', { name: searchLabel, exact: true }).click();
  await chatSearch.getByRole('button', { name: new RegExp(session.title) }).click();
  await expect(chatSearch).toHaveCount(0);
  await expect(page.getByTestId('session-row')).toHaveAttribute('aria-current', 'true');

  const primary = await page.evaluate(() =>
    navigator.userAgent.includes('Mac OS X') ? 'Meta' : 'Control',
  );
  await page.keyboard.press(`${primary}+k`);
  const commandInput = page.getByRole('textbox', { name: 'Command palette' });
  await expect(commandInput).toBeFocused();
  await commandInput.fill('Settings');
  await page.keyboard.press('Enter');

  const settingsSearch = page.getByRole('textbox', { name: 'Search settings' });
  await expect(settingsSearch).toBeVisible();
  await expect(chatSearch).toHaveCount(0);
  await settingsSearch.click();
  await expect(settingsSearch).toBeFocused();
});

// Chat search has its own rebindable chord, shown on the Search row, and the
// window answers it even while the sidebar, and so the row, is collapsed.
test('the chat search shortcut follows its binding and works with the sidebar collapsed', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('droid-workspaces', JSON.stringify(['/repo']));
    window.localStorage.setItem(
      'droid-shortcuts-v1',
      JSON.stringify({ openSearch: 'Meta+Shift+O' }),
    );
  });
  await sessionBridge(page, [session]);
  await page.goto(appUrl);

  const isMac = await page.evaluate(() => navigator.userAgent.includes('Mac OS X'));
  const searchLabel = 'Search chats, messages, and PRs';
  const searchRow = page.getByRole('button', { name: searchLabel, exact: true });
  await expect(searchRow).toContainText(isMac ? '⌘⇧O' : 'Ctrl+Shift+O');

  const toggleSidebar = page.getByRole('button', { name: 'Toggle sidebar' });
  await toggleSidebar.click();
  await expect(searchRow).toHaveCount(0);

  await page.keyboard.press(`${isMac ? 'Meta' : 'Control'}+Shift+O`);
  const chatSearch = page.getByRole('dialog', {
    name: 'Search chats, messages, PRs, or paste a session ID',
  });
  await chatSearch.getByRole('button', { name: new RegExp(session.title) }).click();
  await expect(chatSearch).toHaveCount(0);

  await toggleSidebar.click();
  await expect(page.getByTestId('session-row')).toHaveAttribute('aria-current', 'true');
});

// The store hears only the width a drag ends on, so a sidebar folded by its
// shortcut while a drag is still held reopens at its saved width.
test('a sidebar folded mid-drag reopens at its saved width', async ({ page }) => {
  await page.goto(appUrl);
  const primary = await page.evaluate(() =>
    navigator.userAgent.includes('Mac OS X') ? 'Meta' : 'Control',
  );
  const handle = page.getByRole('separator', { name: 'Resize sidebar' });
  const sidebarWidth = async () =>
    Math.round((await handle.locator('..').boundingBox())?.width ?? 0);
  await expect(handle).toBeVisible();
  const savedWidth = await sidebarWidth();

  const grip = await handle.boundingBox();
  if (!grip) throw new Error('The resize handle has no box.');
  const y = grip.y + grip.height / 2;
  await page.mouse.move(grip.x + grip.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 80, y, { steps: 8 });
  await expect.poll(sidebarWidth).toBe(savedWidth + 80);

  await page.keyboard.press(`${primary}+Backslash`);
  await expect(handle).toHaveCount(0);
  await page.mouse.up();

  await page.keyboard.press(`${primary}+Backslash`);
  await expect(handle).toBeVisible();
  await expect.poll(sidebarWidth).toBe(savedWidth);
});

// The sidebar's right-click menus are ui/Menu: a right-click anchors them at
// the pointer, the chat row's trailing button anchors its menu to its own right
// edge, and Escape closes either one.
test('the sidebar context menus open at the pointer and from the row button', async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('droid-workspaces', JSON.stringify(['/repo']));
  });
  await sessionBridge(page, [session]);
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(appUrl);

  // The menu fades in while rising 4px, so poll the box until it settles
  // rather than reading it mid-animation.
  const gap = async (locator: Locator, point: { x: number; y: number }) => {
    const box = await locator.boundingBox();
    if (!box) return Number.POSITIVE_INFINITY;
    return Math.max(Math.abs(box.x - point.x), Math.abs(box.y - point.y));
  };

  const workspace = page.getByRole('button', { name: 'repo', exact: true });
  await expect(workspace).toBeVisible();
  const workspaceBox = (await workspace.boundingBox())!;
  const workspacePoint = {
    x: Math.round(workspaceBox.x + 40),
    y: Math.round(workspaceBox.y + 8),
  };
  await page.mouse.click(workspacePoint.x, workspacePoint.y, { button: 'right' });

  const workspaceMenu = page.getByRole('menu', { name: 'repo workspace' });
  await expect(workspaceMenu.getByRole('menuitem')).toHaveText(['Remove workspace']);
  await expect
    .poll(() => gap(workspaceMenu, { x: workspacePoint.x, y: workspacePoint.y + 4 }))
    .toBeLessThan(1.5);
  await page.keyboard.press('Escape');
  await expect(workspaceMenu).toHaveCount(0);

  const row = page.getByTestId('session-row');
  await expect(row).toBeVisible();
  const rowBox = (await row.boundingBox())!;
  const rowPoint = { x: Math.round(rowBox.x + 60), y: Math.round(rowBox.y + 10) };
  await page.mouse.click(rowPoint.x, rowPoint.y, { button: 'right' });

  const menu = page.getByRole('menu', { name: 'Chat actions' });
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Open in new tab',
    'Pin chat',
    'Rename chat',
    'Fork chat',
    'Mark as settled',
    'Archive chat',
    'Copy working directory',
    'Copy session ID',
    'Copy session link',
    'Copy as Markdown',
  ]);

  // The menu hangs from the click point with the shared 4px offset.
  await expect.poll(() => gap(menu, { x: rowPoint.x, y: rowPoint.y + 4 })).toBeLessThan(1.5);

  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  // Under the hover "..." button the menu starts at the button's left edge, so
  // it grows over the page and leaves the list readable.
  const actions = page.getByRole('button', { name: /^Actions for / });
  await row.hover();
  await actions.click();
  await expect(menu).toBeVisible();
  const buttonBox = (await actions.boundingBox())!;
  await expect
    .poll(async () => {
      const box = await menu.boundingBox();
      if (!box) return Number.POSITIVE_INFINITY;
      return Math.abs(box.x - buttonBox.x);
    })
    .toBeLessThan(1.5);
  await expect
    .poll(async () => (await menu.boundingBox())!.y)
    .toBeGreaterThanOrEqual(buttonBox.y + buttonBox.height);

  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});

test('an announcement waits for a pause, leads to its setting and never comes back', async ({
  page,
}) => {
  // Every look Playwright takes at the page counts as the user pressing something.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userActivation', { value: { isActive: true } });
    // The launch in which the Bot introduces itself announces nothing.
    localStorage.setItem('droid-sidebar-card-seen:bot-welcome', '1');
  });
  const pause = () =>
    page.evaluate(() => {
      Object.assign(navigator.userActivation, { isActive: false });
    });
  const settings: SuggestionSettings = {
    predictions: false,
    predictionModel: null,
    learnHabits: false,
    tasks: true,
    taskSearch: 'off',
    taskSearchModel: null,
    leftOut: [],
    tasksForgottenAt: 0,
  };
  await page.clock.install();
  await sessionBridge(page, [], [{ type: 'suggestions.settings', settings }]);
  await page.goto(appUrl);
  const announcement = page.getByRole('dialog', { name: 'Your next prompt, already written' });
  const composer = page.getByRole('textbox', { name: 'Prompt' });

  await composer.fill('Half a thought');
  await pause();
  await page.clock.runFor(10_000);
  await expect(announcement).toHaveCount(0);

  await composer.fill('');
  await page.clock.runFor(10_000);
  await expect(announcement).toBeVisible();
  // Tab passes over the controls the film is drawn with.
  await page.keyboard.press('Tab');
  await expect(announcement.getByRole('button', { name: 'Pause' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('switch', { name: 'Prompt predictions' })).toBeVisible();

  await page.reload();
  await expect(composer).toBeVisible();
  await pause();
  await page.clock.runFor(10_000);
  await expect(announcement).toHaveCount(0);
});

test('slash feedback returns a durable copyable report receipt', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(appUrl);

  const composer = page.getByRole('textbox', { name: 'Prompt' });
  await composer.fill('/');
  await page.getByText('bug', { exact: true }).click();

  const dialog = page.getByRole('dialog');
  const details = page.getByRole('textbox', { name: 'Details' });
  await expect(dialog).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bug', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(details).toBeFocused();

  await page.evaluate(() => {
    Reflect.set(window, 'droidex', {
      submitFeedbackReport: async () => ({
        reportId: 'RPT-20260804-A1B2C3D4E5F6',
        userId: 'USR-123456781234',
        eventId: '00112233445566778899aabbccddeeff',
      }),
    });
  });
  await details.fill('The update button stopped responding after download.');
  await page.getByRole('button', { name: 'Submit report' }).click();

  await expect(page.getByRole('heading', { name: 'Report accepted' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Report ID' })).toHaveValue(
    'RPT-20260804-A1B2C3D4E5F6',
  );
  await page.getByRole('button', { name: 'Copy ID' }).click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('RPT-20260804-A1B2C3D4E5F6');
});
