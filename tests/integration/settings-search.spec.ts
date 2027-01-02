import { expect, test, type Page } from '@playwright/test';

const appUrl = process.env.DROIDEX_TEST_URL || '/';

// A DROIDEX Remote browser: the preload marks the window as a paired browser,
// and every other desktop call returns a pending result that is also callable
// as an unsubscribe, so the shell renders without a laptop behind it.
async function asRemoteBrowser(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const pending = () => {
      const result = Object.assign(() => undefined, {
        then: () => result,
        catch: () => result,
        finally: () => result,
      });
      return result;
    };
    const remoteBrowser = {
      handle: 'remote-test',
      trustedUntil: () => Date.now() + 60_000,
      notifications: pending,
      setNotifications: pending,
      forget: pending,
    };
    Object.defineProperty(window, 'droidex', {
      // Linked PCs belong to DROIDEX's own window; a paired browser has no such calls.
      value: new Proxy(
        { remoteBrowser, yourPcs: undefined },
        { get: (api, key) => (key in api ? Reflect.get(api, key) : pending) },
      ),
    });
  });
}

async function openSettingsAndSearch(page: Page, query: string): Promise<void> {
  await page.goto(appUrl);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search settings' }).fill(query);
}

const pageTitle = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });

test.describe('settings search in a Remote browser', () => {
  test.beforeEach(async ({ page }) => {
    await asRemoteBrowser(page);
  });

  test('opens the visible match instead of the laptop-only Passwords & keys tab', async ({
    page,
  }) => {
    await openSettingsAndSearch(page, 'tokens');

    await expect(pageTitle(page, 'General')).toBeVisible();
    await expect(page.getByText(/Open DROIDEX on your laptop/)).toHaveCount(0);
  });
});

test('settings search on the laptop still opens Passwords & keys for its own settings', async ({
  page,
}) => {
  await openSettingsAndSearch(page, 'tokens');

  await expect(pageTitle(page, 'Passwords & keys')).toBeVisible();
});
