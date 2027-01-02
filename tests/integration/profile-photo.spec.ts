import { expect, test, type Page } from '@playwright/test';

const appUrl = process.env.DROIDEX_TEST_URL || '/';

// A 1x1 PNG: enough for the cropper to cover its circle and export a picture.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII=',
  'base64',
);

// A paired browser whose laptop keeps a profile: saves go through
// configureRemote, are recorded on `window.savedProfiles`, and come back as
// the new state. Every other call stays pending, as in settings-search.
async function asPairedBrowser(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const pending = () => {
      const result = Object.assign(() => undefined, {
        then: () => result,
        catch: () => result,
        finally: () => result,
      });
      return result;
    };
    let state: Record<string, unknown> = {
      profile: { displayName: 'Ada', username: 'ada' },
      enabled: true,
      relayUrl: 'wss://relay.example',
      clientUrl: 'https://remote.example',
      trustDays: 7,
      keepAwake: false,
      workspace: '',
      status: 'connected',
      devices: [],
      temporaryDevices: [],
      pending: [],
    };
    const listeners = new Set<(next: unknown) => void>();
    const saved: unknown[] = [];
    Object.defineProperty(window, 'savedProfiles', { value: saved });
    const api: Record<string, unknown> = {
      remoteBrowser: {
        handle: 'ada',
        trustedUntil: () => Date.now() + 60_000,
        notifications: pending,
        setNotifications: pending,
        forget: pending,
      },
      // Linked PCs belong to DROIDEX's own window; a paired browser has no such calls.
      yourPcs: undefined,
      getRemoteState: () => Promise.resolve(state),
      onRemoteState: (listener: (next: unknown) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      configureRemote: (patch: Record<string, unknown>) => {
        saved.push(structuredClone(patch.profile));
        state = { ...state, ...patch };
        for (const listener of listeners) listener(state);
        return Promise.resolve(state);
      },
    };
    Object.defineProperty(window, 'droidex', {
      value: new Proxy(api, { get: (target, key) => (key in target ? target[key] : pending) }),
    });
  });
}

const savedProfiles = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { savedProfiles: { displayName: string; photo?: string }[] })
        .savedProfiles,
  );

test('a paired browser edits its profile photo and keeps it when only the nickname changes', async ({
  page,
}) => {
  await asPairedBrowser(page);
  await page.goto(appUrl);

  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Profile, Ada' }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('textbox', { name: 'Username' })).toBeDisabled();
  await expect(dialog.getByText('Change your username in DROIDEX on your laptop.')).toBeVisible();

  const picker = dialog.getByLabel('Choose a photo');
  await picker.setInputFiles({
    name: 'notes.png',
    mimeType: 'image/png',
    buffer: Buffer.from('no'),
  });
  await expect(dialog.getByRole('alert')).toHaveText(/could not be opened/);

  await picker.setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: TINY_PNG });
  await expect(dialog.getByRole('group', { name: 'Photo position' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Use photo' }).click();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden();

  const [withPhoto] = await savedProfiles(page);
  expect(withPhoto.displayName).toBe('Ada');
  expect(withPhoto.photo).toMatch(/^data:image\/(webp|jpeg);base64,/);

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Nickname' }).fill('Ada L');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden();
  const [, renamed] = await savedProfiles(page);
  expect(renamed).toEqual({ displayName: 'Ada L', username: 'ada', photo: withPhoto.photo });
});
