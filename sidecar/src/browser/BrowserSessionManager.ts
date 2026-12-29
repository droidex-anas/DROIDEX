import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserDesignReferenceDir } from './browserPaths.js';
import { normalizeBrowserUrl } from './browserUrl.js';
import { DesignReferences } from '../design/designReferences.js';
import type {
  BrowserColorScheme,
  ClientCommand,
  BrowserConsoleEvent,
  BrowserElementInspection,
  BrowserNativeOkResult,
  BrowserNetworkEvent,
  BrowserViewport,
  BrowserSignIn,
  BrowserViewportMode,
} from '@droidex/protocol';
import type {
  BrowserActionResult,
  BrowserClickOptions,
  BrowserConfirm,
  BrowserFillOptions,
  BrowserPressOptions,
  BrowserReadOptions,
  BrowserScreenshot,
  BrowserScreenshotOptions,
  BrowserState,
  BrowserTarget,
  BrowserTextRange,
  BrowserTypeOptions,
  BrowserWaitCondition,
  StoredPageReference,
  ScrollDirection,
} from './types.js';

export interface BrowserSessionManagerOptions {
  emit?: (
    event:
      | { type: 'browser.updated'; state: BrowserState }
      | { type: 'browser.error'; appSessionId?: string; message: string },
  ) => void;
  runtimeFactory?: (
    browserSessionId: string,
    viewport: BrowserViewport,
    appSessionId: string,
  ) => BrowserRuntime;
  browserDataDir?: string;
  /** The chats' marks, which a page's go from when it closes. */
  references?: DesignReferences;
}

export interface BrowserRuntime {
  open(url: string, options?: BrowserConfirm): Promise<BrowserActionResult>;
  reload(options?: BrowserConfirm): Promise<BrowserActionResult>;
  goBack(options?: BrowserConfirm): Promise<BrowserActionResult>;
  goForward(options?: BrowserConfirm): Promise<BrowserActionResult>;
  setViewport(viewport: BrowserViewport, mode: BrowserViewportMode): Promise<void>;
  setColorScheme(colorScheme: BrowserColorScheme): Promise<void>;
  screenshot(options?: BrowserScreenshotOptions): Promise<BrowserScreenshot>;
  readPage(options?: BrowserReadOptions): Promise<string>;
  readText(range?: BrowserTextRange): Promise<string>;
  find(query: string): Promise<{ text: string; matches: number }>;
  changes(): Promise<string>;
  click(target: BrowserTarget, options?: BrowserClickOptions): Promise<BrowserActionResult>;
  drag(
    from: BrowserTarget,
    to: BrowserTarget,
    options?: BrowserConfirm,
  ): Promise<BrowserActionResult>;
  hover(target: BrowserTarget): Promise<BrowserActionResult>;
  fill(ref: string, value: string, options?: BrowserFillOptions): Promise<BrowserActionResult>;
  type(text: string, options?: BrowserTypeOptions): Promise<BrowserActionResult>;
  press(key: string, options?: BrowserPressOptions): Promise<BrowserActionResult>;
  scroll(
    direction: ScrollDirection | undefined,
    pixels: number | undefined,
    target: BrowserTarget,
  ): Promise<BrowserActionResult>;
  inspect(target: { ref: string } | { selector: string }): Promise<BrowserElementInspection>;
  wait(condition: BrowserWaitCondition): Promise<BrowserActionResult>;
  awaitViewport(viewport: BrowserViewport): Promise<BrowserActionResult>;
  network(): Promise<BrowserNetworkEvent[]>;
  console(): Promise<BrowserConsoleEvent[]>;
  evaluate(script: string): Promise<BrowserActionResult>;
  fillCredentials?(): Promise<BrowserActionResult>;
  /** Drops what the agent has under way and says where the page is, as the user may have moved it. */
  handOver(userControl: boolean): Promise<BrowserNativeOkResult['address']>;
  close(): Promise<void>;
}

interface ManagedBrowserSession {
  id: string;
  appSessionId: string;
  runtime: BrowserRuntime;
  state: BrowserState;
  /** The size change in progress; the next one starts after it. */
  sizing: Promise<unknown>;
}

/** The browser's state after an action, and what the agent reads about it. */
export interface BrowserOutcome {
  state: BrowserState;
  text: string;
  /** For a scroll in a direction, whether anything moved. */
  scrolled?: boolean | undefined;
  /** For a login to fill, the site the user has to be asked about first. */
  signIn?: BrowserSignIn | undefined;
}

// The standard sizes an agent picks from; the renderer has the same ones for
// the user. Fit follows the user's pane.
const STANDARD_VIEWPORTS: Record<Exclude<BrowserViewportMode, 'fit'>, BrowserViewport> = {
  desktop: { width: 1440, height: 900, deviceScaleFactor: 2 },
  laptop: { width: 1280, height: 800, deviceScaleFactor: 2 },
  tablet: { width: 820, height: 1180, deviceScaleFactor: 2 },
  mobile: { width: 390, height: 844, deviceScaleFactor: 2 },
};
const DEFAULT_BROWSER_VIEWPORT = STANDARD_VIEWPORTS.desktop;
const USER_HAS_CONTROL =
  'The user has taken control of this browser, so you can neither use nor see its page until they give it back. Go on with what does not need it, or end your turn and say what you still have to do there.';

export class BrowserSessionManager {
  private readonly sessions = new Map<string, ManagedBrowserSession>();
  // Browsers closed in this run, by browser session id. A restore sent before
  // the app heard of the close must not bring one back over its closing page.
  private readonly closed = new Set<string>();
  readonly references: DesignReferences;

  constructor(private readonly options: BrowserSessionManagerOptions = {}) {
    this.references = options.references ?? new DesignReferences(options.browserDataDir);
  }

  async open(input: {
    appSessionId: string;
    url: string;
    viewport?: BrowserViewport;
    viewportMode?: BrowserViewportMode;
    /** Set for an agent's own navigation, as for the three below. */
    confirm?: boolean;
  }): Promise<BrowserOutcome> {
    const session = this.sessionFor(input.appSessionId, input.viewport, input.viewportMode);
    if (isAgents(input)) refuseUnderUserControl(session);
    const url = normalizeBrowserUrl(input.url);
    if (input.viewport || input.viewportMode) {
      // The size's name goes too: Tablet and Phone make the page a touch device.
      await session.runtime.setViewport(session.state.viewport, session.state.viewportMode);
      this.assertCurrent(session);
    }
    session.state = {
      ...session.state,
      url,
      canGoBack: false,
      canGoForward: false,
      viewport: input.viewport ?? session.state.viewport,
      viewportMode: input.viewportMode ?? session.state.viewportMode,
    };
    this.emitUpdated(session.state);
    return this.applied(session, await session.runtime.open(url, { confirm: input.confirm }));
  }

  async reload(appSessionId: string, options?: BrowserConfirm): Promise<BrowserOutcome> {
    const session = this.requireSession(appSessionId);
    if (isAgents(options)) refuseUnderUserControl(session);
    return this.applied(session, await session.runtime.reload(options));
  }

  async goBack(appSessionId: string, options?: BrowserConfirm): Promise<BrowserOutcome> {
    const session = this.agentSession(appSessionId);
    return this.applied(session, await session.runtime.goBack(options));
  }

  async goForward(appSessionId: string, options?: BrowserConfirm): Promise<BrowserOutcome> {
    const session = this.agentSession(appSessionId);
    return this.applied(session, await session.runtime.goForward(options));
  }

  /** The user takes the page to themselves, or gives it back. What the agent already began still ends, unseen by it. */
  async setUserControl(appSessionId: string, userControl: boolean): Promise<void> {
    const session = this.requireSession(appSessionId);
    session.state = { ...session.state, userControl };
    try {
      const address = await session.runtime.handOver(userControl);
      session.state = { ...session.state, ...address };
    } finally {
      if (this.resolveSession(appSessionId) === session) this.emitUpdated(session.state);
    }
  }

  resizeViewport(input: {
    appSessionId: string;
    viewport: BrowserViewport;
    viewportMode: BrowserViewportMode;
    follow?: boolean;
  }): Promise<BrowserState> {
    const session = this.requireSession(input.appSessionId);
    // One size change at a time, so a Fit report never lands between a
    // pick's change to the page and its state.
    const change = session.sizing.then(() => this.resize(session, input));
    session.sizing = change.catch(() => undefined);
    return change;
  }

  private async resize(
    session: ManagedBrowserSession,
    input: { viewport: BrowserViewport; viewportMode: BrowserViewportMode; follow?: boolean },
  ): Promise<BrowserState> {
    // A change queued behind a close never reaches the closed browser.
    this.assertCurrent(session);
    // The pane's size for Fit never undoes a size picked in the meantime.
    const stale = () => input.follow && session.state.viewportMode !== 'fit';
    if (stale()) return session.state;
    await session.runtime.setViewport(input.viewport, input.viewportMode);
    this.assertCurrent(session);
    if (stale()) return session.state;
    session.state = {
      ...session.state,
      viewport: input.viewport,
      viewportMode: input.viewportMode,
    };
    this.emitUpdated(session.state);
    return session.state;
  }

  /** Asks the page for its light or dark scheme, or the app's with auto. */
  async useColorScheme(appSessionId: string, colorScheme: BrowserColorScheme): Promise<void> {
    const session = this.agentSession(appSessionId);
    await session.runtime.setColorScheme(colorScheme);
    this.assertCurrent(session);
  }

  /** A standard size, or Fit, which keeps the size until the pane sets it. */
  // A standard size answers once the page has taken it; the pane applies it a
  // frame or two after the state goes out.
  async useViewport(appSessionId: string, mode: BrowserViewportMode): Promise<BrowserState> {
    const session = this.agentSession(appSessionId);
    if (mode === 'fit')
      return this.resizeViewport({
        appSessionId,
        viewport: session.state.viewport,
        viewportMode: mode,
      });
    const viewport = STANDARD_VIEWPORTS[mode];
    await this.resizeViewport({ appSessionId, viewport, viewportMode: mode });
    try {
      return this.applied(session, await session.runtime.awaitViewport(viewport)).state;
    } catch (error) {
      // The user picked another size meanwhile, on this same browser; the
      // answer says so.
      if (this.resolveSession(appSessionId) === session && session.state.viewportMode !== mode)
        return session.state;
      throw error;
    }
  }

  async click(
    input: { appSessionId: string } & BrowserPoint & BrowserClickOptions,
  ): Promise<BrowserOutcome> {
    const session = this.agentSession(input.appSessionId);
    const target = targetFrom(input);
    const { button, count, modifiers, confirm } = input;
    return this.applied(
      session,
      await session.runtime.click(target, { button, count, modifiers, confirm }),
    );
  }

  async drag(
    appSessionId: string,
    from: BrowserPoint,
    to: BrowserPoint,
    options: BrowserConfirm = {},
  ): Promise<BrowserOutcome> {
    const session = this.agentSession(appSessionId);
    return this.applied(
      session,
      await session.runtime.drag(targetFrom(from), targetFrom(to), options),
    );
  }

  async hover(input: { appSessionId: string } & BrowserPoint): Promise<BrowserOutcome> {
    const session = this.agentSession(input.appSessionId);
    const target = targetFrom(input);
    return this.applied(session, await session.runtime.hover(target));
  }

  async fill(
    appSessionId: string,
    ref: string,
    value: string,
    options: BrowserFillOptions = {},
  ): Promise<BrowserOutcome> {
    const session = this.agentSession(appSessionId);
    return this.applied(session, await session.runtime.fill(ref, value, options));
  }

  readPage(appSessionId: string, options: BrowserReadOptions = {}): Promise<string> {
    return this.agentSession(appSessionId).runtime.readPage(options);
  }

  async readText(appSessionId: string, range?: BrowserTextRange): Promise<string> {
    return this.agentSession(appSessionId).runtime.readText(range);
  }

  async find(appSessionId: string, query: string): Promise<string> {
    return (await this.agentSession(appSessionId).runtime.find(query)).text;
  }

  // What the page's text and controls show that they did not when the agent
  // last looked.
  async changes(appSessionId: string): Promise<string> {
    return this.agentSession(appSessionId).runtime.changes();
  }

  // Checked in the desktop app, where the page is, until it holds or the
  // wait runs out.
  async wait(appSessionId: string, condition: BrowserWaitCondition): Promise<BrowserOutcome> {
    const session = this.agentSession(appSessionId);
    return this.applied(session, await session.runtime.wait(condition));
  }

  async type(
    appSessionId: string,
    text: string,
    options: BrowserTypeOptions = {},
  ): Promise<BrowserOutcome> {
    const session = this.agentSession(appSessionId);
    return this.applied(session, await session.runtime.type(text, options));
  }

  async press(
    appSessionId: string,
    key: string,
    options: BrowserPressOptions = {},
  ): Promise<BrowserOutcome> {
    const session = this.agentSession(appSessionId);
    return this.applied(session, await session.runtime.press(key, options));
  }

  // A direction scrolls the page (at its middle) or the ref; a ref with no
  // direction is only brought into view.
  async scroll(
    appSessionId: string,
    input: { direction?: ScrollDirection; pixels?: number; ref?: string },
  ): Promise<BrowserOutcome> {
    const session = this.agentSession(appSessionId);
    if (!input.ref && !input.direction) throw new Error('Pass a direction, a ref, or both.');
    const target: BrowserTarget = input.ref
      ? { ref: input.ref }
      : {
          x: Math.round(session.state.viewport.width / 2),
          y: Math.round(session.state.viewport.height / 2),
        };
    return this.applied(
      session,
      await session.runtime.scroll(input.direction, input.pixels, target),
    );
  }

  async inspect(
    appSessionId: string,
    input: { ref?: string; selector?: string },
  ): Promise<BrowserElementInspection> {
    const session = this.agentSession(appSessionId);
    if (input.ref) return session.runtime.inspect({ ref: input.ref });
    const selector = input.selector?.trim();
    if (!selector) throw new Error('Browser inspection requires a ref or selector.');
    return session.runtime.inspect({ selector });
  }

  /** The requests that finished since the last read. */
  async network(appSessionId: string): Promise<BrowserNetworkEvent[]> {
    return this.agentSession(appSessionId).runtime.network();
  }

  /** The console messages since the last read. */
  async console(appSessionId: string): Promise<BrowserConsoleEvent[]> {
    return this.agentSession(appSessionId).runtime.console();
  }

  /** Runs script in the current web page. */
  async evaluate(appSessionId: string, script: string): Promise<BrowserOutcome> {
    const session = this.agentSession(appSessionId);
    return this.applied(session, await session.runtime.evaluate(script));
  }

  async fillCredentials(appSessionId: string): Promise<BrowserOutcome> {
    const session = this.agentSession(appSessionId);
    if (!session.runtime.fillCredentials) {
      throw new Error('Credential autofill is only available in the live DROIDEX browser.');
    }
    return this.applied(session, await session.runtime.fillCredentials());
  }

  /** The screenshot, also saved for harnesses that drop images. */
  async screenshot(
    appSessionId: string,
    options: BrowserScreenshotOptions = {},
  ): Promise<BrowserScreenshot & { path: string }> {
    const session = this.agentSession(appSessionId);
    const shot = await session.runtime.screenshot(options);
    // A picture of a browser closed or replaced while it was taken is not the page's.
    this.assertCurrent(session);
    const extension = shot.mimeType === 'image/png' ? 'png' : 'jpg';
    const path = await this.persistImage(
      appSessionId,
      `screenshot-${Date.now().toString(36)}.${extension}`,
      shot.image,
    );
    this.assertCurrent(session);
    return { ...shot, path };
  }

  state(appSessionId: string): BrowserState | undefined {
    return this.resolveSession(appSessionId)?.state;
  }

  states(): BrowserState[] {
    return [...this.sessions.values()].map(({ state }) => state);
  }

  designContext(appSessionId: string): {
    state: BrowserState;
    references: StoredPageReference[];
  } {
    const session = this.agentSession(appSessionId);
    return {
      state: session.state,
      references: this.references.list(appSessionId, 'page'),
    };
  }

  /**
   * Takes up the browsers the app kept from its last run, each under its own
   * id and page, so the user's page is neither reloaded nor replaced. A chat
   * that already has a browser keeps it, and one closed here stays closed:
   * those chats are returned, so the app can close them too.
   */
  restore(browsers: Extract<ClientCommand, { type: 'browser.restore' }>['browsers']): string[] {
    const closed: string[] = [];
    for (const browser of browsers) {
      const { appSessionId, browserSessionId, url } = browser;
      if (!nonEmpty(appSessionId) || !nonEmpty(browserSessionId) || !nonEmpty(url)) continue;
      if (this.hasSession(appSessionId)) continue;
      if (this.closed.has(browserSessionId)) {
        closed.push(appSessionId);
        continue;
      }
      this.sessionFor(appSessionId, browser.viewport, browser.viewportMode, {
        browserSessionId,
        url,
      });
      if (browser.userControl)
        this.setUserControl(appSessionId, true).catch((error: unknown) => {
          console.error(`The page of chat ${appSessionId} could not be kept to the user`, error);
        });
    }
    return closed;
  }

  hasSession(appSessionId: string): boolean {
    return this.resolveSession(appSessionId) !== undefined;
  }

  async close(appSessionId: string): Promise<void> {
    const session = this.resolveSession(appSessionId);
    if (!session) return;
    // Gone before it shuts down, so nothing it answers meanwhile is shown.
    this.sessions.delete(appSessionId);
    this.closed.add(session.id);
    this.references.dropKind(appSessionId, 'page');
    await session.runtime.close();
  }

  /** The final cleanup: every browser closes. */
  async closeAll(): Promise<void> {
    const closing = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.all(closing.map((session) => session.runtime.close().catch(() => undefined)));
  }

  private sessionFor(
    appSessionId: string,
    viewport?: BrowserViewport,
    viewportMode?: BrowserViewportMode,
    restored?: { browserSessionId: string; url: string },
  ): ManagedBrowserSession {
    const key = appSessionId;
    const existing = this.sessions.get(key);
    if (existing) {
      existing.state = {
        ...existing.state,
        viewport: viewport ?? existing.state.viewport,
        viewportMode: viewportMode ?? existing.state.viewportMode,
      };
      return existing;
    }
    const initialViewportMode = viewportMode ?? 'fit';
    const initialViewport =
      viewport ??
      (initialViewportMode === 'fit'
        ? DEFAULT_BROWSER_VIEWPORT
        : STANDARD_VIEWPORTS[initialViewportMode]);
    const id = restored?.browserSessionId ?? `browser-${appSessionId}-${Date.now().toString(36)}`;
    const runtime = this.options.runtimeFactory?.(id, initialViewport, appSessionId);
    if (!runtime) {
      throw new Error('Browser runtime is not configured.');
    }
    const session: ManagedBrowserSession = {
      id,
      appSessionId,
      runtime,
      sizing: Promise.resolve(),
      state: {
        browserSessionId: id,
        appSessionId,
        url: restored?.url ?? 'about:blank',
        viewport: initialViewport,
        viewportMode: initialViewportMode,
        scroll: { x: 0, y: 0 },
      },
    };
    this.sessions.set(key, session);
    return session;
  }

  private requireSession(appSessionId: string): ManagedBrowserSession {
    const session = this.resolveSession(appSessionId);
    if (!session) throw new Error('No page is open in this chat yet; open one with browser_open.');
    return session;
  }

  /** The chat's page for its agent, which has none while the user has it. */
  private agentSession(appSessionId: string): ManagedBrowserSession {
    const session = this.requireSession(appSessionId);
    refuseUnderUserControl(session);
    return session;
  }

  private resolveSession(appSessionId: string): ManagedBrowserSession | undefined {
    return this.sessions.get(appSessionId);
  }

  // An answer for a browser that was closed, or replaced, while it ran is
  // never shown: it would bring back the closed one's state.
  private applied(session: ManagedBrowserSession, result: BrowserActionResult): BrowserOutcome {
    this.assertCurrent(session);
    session.state = { ...session.state, ...result.snapshot };
    this.emitUpdated(session.state);
    return {
      state: session.state,
      text: result.text,
      scrolled: result.scrolled,
      signIn: result.signIn,
    };
  }

  private assertCurrent(session: ManagedBrowserSession): void {
    if (this.resolveSession(session.appSessionId) !== session)
      throw new Error('The browser was closed while the action ran.');
  }

  private async persistImage(appSessionId: string, name: string, base64: string): Promise<string> {
    const dir = browserDesignReferenceDir(appSessionId, this.options.browserDataDir);
    await mkdir(dir, { recursive: true });
    const path = join(dir, name);
    await writeFile(path, Buffer.from(base64, 'base64'));
    return path;
  }

  private emitUpdated(state: BrowserState): void {
    this.options.emit?.({ type: 'browser.updated', state });
  }
}

/** Only an agent's own navigation says how to answer what the page asks. */
function isAgents({ confirm }: BrowserConfirm = {}): boolean {
  return confirm !== undefined;
}

function refuseUnderUserControl({ state }: ManagedBrowserSession): void {
  if (state.userControl) throw new Error(USER_HAS_CONTROL);
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

interface BrowserPoint {
  ref?: string;
  x?: number;
  y?: number;
}

function targetFrom(input: BrowserPoint): BrowserTarget {
  if (input.ref) return { ref: input.ref };
  if (input.x === undefined || input.y === undefined)
    throw new Error('Browser interaction requires either a ref or x/y coordinates.');
  return { x: input.x, y: input.y };
}
