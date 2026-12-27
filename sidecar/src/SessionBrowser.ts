import type {
  BrowserNativeRequest,
  ClientCommand,
  LibraryAttachmentRef,
  ProviderMention,
  ResponseFormat,
  ServerEvent,
  CanvasTurnContext,
  BrowserViewport,
} from '@droidex/protocol';

import { errMsg } from './errors.js';
import { NativeBrowserRuntime } from './browser/NativeBrowserRuntime.js';
import type { RequestBrowser } from './browser/desktopBrowserChannel.js';
import type { DesignReferences } from './design/designReferences.js';
import type { BrowserSessionManager } from './browser/BrowserSessionManager.js';

type Emit = (event: ServerEvent) => void;

export type SessionBrowsers = Pick<
  BrowserSessionManager,
  | 'open'
  | 'close'
  | 'closeAll'
  // Runtime retirement asks whether a session is still holding a browser.
  | 'hasSession'
  | 'restore'
  | 'reload'
  | 'resizeViewport'
  | 'setUserControl'
  | 'state'
  | 'states'
>;

export interface SessionBrowserDependencies {
  browsers: SessionBrowsers;
  references: DesignReferences;
  emit: Emit;
  /** Frames a prompt's text for its chat: an App request or a side-chat question. */
  framePrompt: (appSessionId: string, text: string, responseFormat?: ResponseFormat) => string;
  sendPrompt: (
    appSessionId: string,
    prompt: string,
    mentions?: ProviderMention[],
    canvasContext?: CanvasTurnContext,
    libraryAttachments?: LibraryAttachmentRef[],
  ) => Promise<void>;
  /** Waits for any in-flight runtime close before opening a browser for this chat. */
  waitForPendingClose?: (appSessionId: string) => Promise<void> | undefined;
  /** Runs a request in the desktop app, which owns the pages. */
  requestBrowser: RequestBrowser;
}

let nativeBrowserSeq = 0;
const nextNativeBrowserRequestId = () =>
  `browser-native-${Date.now().toString(36)}-${(nativeBrowserSeq++).toString(36)}`;

type BrowserCommand = Exclude<
  Extract<ClientCommand, { type: `browser.${string}` | `design.${string}` }>,
  { type: 'browser.close' }
>;

export class SessionBrowser {
  private readonly pendingOpens = new Map<string, Set<{ cancelled: boolean }>>();

  constructor(private readonly d: SessionBrowserDependencies) {}

  createRuntime(
    browserSessionId: string,
    viewport: BrowserViewport,
    appSessionId: string,
  ): NativeBrowserRuntime {
    return new NativeBrowserRuntime({
      browserSessionId,
      appSessionId,
      viewport,
      request: (request) => this.requestNativeBrowser(request),
      nextRequestId: nextNativeBrowserRequestId,
    });
  }

  async handle(cmd: BrowserCommand): Promise<void> {
    switch (cmd.type) {
      case 'browser.open':
        await this.open(cmd);
        return;
      case 'browser.restore':
        await this.restore(cmd);
        return;
      case 'browser.reload':
        await this.reload(cmd);
        return;
      case 'browser.resizeViewport':
        await this.resizeViewport(cmd);
        return;
      case 'browser.setUserControl':
        await this.handleBrowser(cmd.appSessionId, () =>
          this.d.browsers.setUserControl(cmd.appSessionId, cmd.userControl),
        );
        return;
      case 'design.addReference':
        await this.addReference(cmd);
        return;
      case 'design.removeReferences':
        this.d.references.remove(cmd.appSessionId, cmd.ids);
        return;
      case 'design.sendPrompt':
        await this.sendDesignPrompt(cmd);
        return;
    }
    cmd satisfies never;
  }

  private async open(cmd: Extract<ClientCommand, { type: 'browser.open' }>): Promise<void> {
    await this.handleBrowser(cmd.appSessionId, () => {
      const appSessionId = this.requireBrowserAppSessionId(cmd.appSessionId);
      const openBrowser = () =>
        this.d.browsers.open({
          ...cmd,
          appSessionId,
        });
      const pendingClose = this.d.waitForPendingClose?.(appSessionId);
      if (!pendingClose) return openBrowser();
      return this.openAfterClose(appSessionId, pendingClose, openBrowser);
    });
  }

  private async openAfterClose(
    appSessionId: string,
    pendingClose: Promise<void>,
    openBrowser: () => Promise<unknown>,
  ): Promise<void> {
    const pending = { cancelled: false };
    const active = this.pendingOpens.get(appSessionId) ?? new Set();
    active.add(pending);
    this.pendingOpens.set(appSessionId, active);
    try {
      await pendingClose;
    } finally {
      active.delete(pending);
      if (active.size === 0 && this.pendingOpens.get(appSessionId) === active) {
        this.pendingOpens.delete(appSessionId);
      }
    }
    if (pending.cancelled) return;
    await openBrowser();
  }

  private cancelPendingOpens(appSessionId: string): void {
    const active = this.pendingOpens.get(appSessionId);
    if (!active) return;
    for (const pending of active) pending.cancelled = true;
    this.pendingOpens.delete(appSessionId);
  }

  async close(cmd: Extract<ClientCommand, { type: 'browser.close' }>): Promise<void> {
    await this.handleBrowser(cmd.appSessionId, async () => {
      const appSessionId = this.requireBrowserAppSessionId(cmd.appSessionId);
      this.cancelPendingOpens(appSessionId);
      await this.d.browsers.close(appSessionId);
      // A browser the chat opened again meanwhile is not the one that closed.
      if (!this.d.browsers.hasSession(appSessionId))
        this.d.emit({ type: 'browser.closed', appSessionId });
    });
  }

  private async restore(cmd: Extract<ClientCommand, { type: 'browser.restore' }>): Promise<void> {
    await this.handleBrowser(undefined, () => {
      // A browser closed while the app was away is closed for it too.
      for (const appSessionId of this.d.browsers.restore(cmd.browsers))
        this.d.emit({ type: 'browser.closed', appSessionId });
    });
  }

  private async reload(cmd: Extract<ClientCommand, { type: 'browser.reload' }>): Promise<void> {
    await this.handleBrowser(cmd.appSessionId, () =>
      this.d.browsers.reload(this.requireBrowserAppSessionId(cmd.appSessionId)),
    );
  }

  private async resizeViewport(
    cmd: Extract<ClientCommand, { type: 'browser.resizeViewport' }>,
  ): Promise<void> {
    await this.handleBrowser(cmd.appSessionId, () =>
      this.d.browsers.resizeViewport({
        ...cmd,
        appSessionId: this.requireBrowserAppSessionId(cmd.appSessionId),
      }),
    );
  }

  private async addReference(
    cmd: Extract<ClientCommand, { type: 'design.addReference' }>,
  ): Promise<void> {
    await this.handleBrowser(cmd.appSessionId, async () => {
      const appSessionId = this.requireBrowserAppSessionId(cmd.appSessionId);
      // A pick that arrives after its browser closed is not kept.
      if (cmd.reference.kind === 'page' && !this.d.browsers.hasSession(appSessionId))
        throw new Error('The browser was closed while the mark was saved.');
      await this.d.references.add(appSessionId, cmd.reference);
    });
  }

  private async sendDesignPrompt(
    cmd: Extract<ClientCommand, { type: 'design.sendPrompt' }>,
  ): Promise<void> {
    await this.handleBrowser(cmd.appSessionId, async () => {
      const appSessionId = this.requireBrowserAppSessionId(cmd.appSessionId);
      // Only the instruction is framed, so the pack stays first and the turn
      // is still known as a design turn.
      const prompt = await this.d.references.prompt({
        ...cmd,
        appSessionId,
        frame: (instruction) => this.d.framePrompt(appSessionId, instruction, cmd.responseFormat),
      });
      await this.d.sendPrompt(
        appSessionId,
        prompt,
        cmd.mentions,
        cmd.canvasContext,
        cmd.libraryAttachments,
      );
    });
  }

  private async requestNativeBrowser(request: BrowserNativeRequest) {
    const result = await this.d.requestBrowser(request);
    if (!result.ok) throw new Error(result.error || 'DROIDEX browser action failed.');
    return result;
  }

  private async handleBrowser(
    appSessionId: string | undefined,
    action: () => unknown,
  ): Promise<void> {
    try {
      await action();
    } catch (err) {
      const message = errMsg(err);
      this.d.emit({ type: 'browser.error', appSessionId, message });
      this.d.emit({ type: 'error', code: 'browser.error', appSessionId, message });
    }
  }

  private requireBrowserAppSessionId(appSessionId?: string): string {
    if (!appSessionId) {
      throw new Error(
        'Browser sessions are scoped to a Droid chat. Select or create a chat before opening the browser.',
      );
    }
    return appSessionId;
  }
}
