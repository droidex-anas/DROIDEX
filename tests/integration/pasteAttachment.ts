import { expect, type Page } from '@playwright/test';

/** Pastes a file into the composer and waits until the app asks the desktop to save it. */
export async function pasteAttachment(page: Page, save: () => Promise<string>): Promise<void> {
  let saving = false;
  await page.exposeFunction('saveTestAttachment', () => {
    saving = true;
    return save();
  });
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).evaluate((editor) => {
    // The app reads the file before it saves it. Whatever mounts meanwhile takes the page for
    // the desktop app, so every other call has to exist and stay pending.
    const pending = () => {
      const result = Object.assign(() => undefined, {
        then: () => result,
        catch: () => result,
        finally: () => result,
      });
      return result;
    };
    const calls = {
      remoteBrowser: undefined,
      openBridgeSocket: undefined,
      pathForFile: () => '',
      saveAttachment: () => {
        Reflect.deleteProperty(window, 'droidex');
        return Reflect.get(window, 'saveTestAttachment')();
      },
    };
    Object.defineProperty(window, 'droidex', {
      configurable: true,
      value: new Proxy(calls, {
        get: (target, key) => (key in target ? target[key as keyof typeof target] : pending),
      }),
    });
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(['Review notes'], 'notes.txt', { type: 'text/plain' }));
    editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData }));
  });
  await expect.poll(() => saving).toBe(true);
}
