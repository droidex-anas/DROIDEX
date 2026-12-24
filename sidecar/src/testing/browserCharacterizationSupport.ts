import type { BrowserSnapshot, BrowserState } from '../browser/types.js';
import type { SessionManagerDependencies } from '../SessionManager.js';
import type { BrowserOutcome } from '../browser/BrowserSessionManager.js';
import type {
  BrowserNativeRequest,
  BrowserNativeResult,
  BrowserViewport,
  BrowserViewportMode,
  ServerEvent,
} from '@droidex/protocol';

export interface BrowserRecordedCall {
  target: 'browser' | 'cleanup';
  method: string;
  args: unknown[];
}

type BrowserEventEmitter = (event: Extract<ServerEvent, { type: 'browser.updated' }>) => void;

type SessionBrowserDependencies = SessionManagerDependencies['browsers'];

const DEFAULT_BROWSER_VIEWPORT: BrowserViewport = {
  width: 1200,
  height: 800,
  deviceScaleFactor: 2,
};

export class FakeBrowserSessionManager implements SessionBrowserDependencies {
  readonly calls: BrowserRecordedCall[] = [];
  nextCloseAllError?: Error;
  private readonly pages = new Map<string, BrowserState>();

  constructor(
    private readonly record: (call: BrowserRecordedCall) => void,
    private readonly emit?: BrowserEventEmitter,
  ) {}

  open(input: Parameters<SessionBrowserDependencies['open']>[0]): Promise<BrowserOutcome> {
    const existing = this.pages.get(input.appSessionId);
    const state = browserState(
      input.appSessionId,
      input.url,
      input.viewport ?? existing?.viewport ?? DEFAULT_BROWSER_VIEWPORT,
      input.viewportMode ?? existing?.viewportMode ?? 'fit',
    );
    this.pages.set(input.appSessionId, state);
    this.recordCall('browser', 'open', [input]);
    this.emit?.({ type: 'browser.updated', state });
    return Promise.resolve({ state, text: '' });
  }

  hasSession(appSessionId: string): boolean {
    return this.pages.has(appSessionId);
  }

  state(appSessionId: string): BrowserState | undefined {
    return this.pages.get(appSessionId);
  }

  states(): BrowserState[] {
    return [...this.pages.values()];
  }

  setUserControl(appSessionId: string, userControl: boolean): Promise<void> {
    const state = { ...this.requireOpenSession(appSessionId), userControl };
    this.pages.set(appSessionId, state);
    this.emit?.({ type: 'browser.updated', state });
    return Promise.resolve();
  }

  reload(appSessionId: string): Promise<BrowserOutcome> {
    const state = this.requireOpenSession(appSessionId);
    this.recordCall('browser', 'reload', [appSessionId]);
    this.emit?.({ type: 'browser.updated', state });
    return Promise.resolve({ state, text: '' });
  }

  readonly restore: SessionBrowserDependencies['restore'] = () => [];

  readonly resizeViewport: SessionBrowserDependencies['resizeViewport'] = () =>
    unsupportedBrowserMethod('resizeViewport');

  readonly addReference: SessionBrowserDependencies['addReference'] = () =>
    unsupportedBrowserMethod('addReference');

  readonly removeReferences: SessionBrowserDependencies['removeReferences'] = () => undefined;

  readonly designPrompt: SessionBrowserDependencies['designPrompt'] = () =>
    unsupportedBrowserMethod('designPrompt');

  close(appSessionId: string): Promise<void> {
    this.pages.delete(appSessionId);
    this.recordCall('cleanup', 'browser.close', [appSessionId]);
    return Promise.resolve();
  }

  closeAll(): Promise<void> {
    this.pages.clear();
    this.recordCall('cleanup', 'browser.closeAll', []);
    const error = this.nextCloseAllError;
    delete this.nextCloseAllError;
    if (error) return Promise.reject(error);
    return Promise.resolve();
  }

  private requireOpenSession(appSessionId: string): BrowserState {
    const state = this.pages.get(appSessionId);
    if (!state) throw new Error('No page is open in this chat yet; open one with browser_open.');
    return state;
  }

  private recordCall(target: BrowserRecordedCall['target'], method: string, args: unknown[]): void {
    const call = { target, method, args };
    this.calls.push(call);
    this.record(call);
  }
}

function unsupportedBrowserMethod(method: string): Promise<never> {
  return Promise.reject(new Error(`FakeBrowserSessionManager does not implement ${method}.`));
}

function browserState(
  appSessionId: string,
  url: string,
  viewport: BrowserViewport,
  viewportMode: BrowserViewportMode,
): BrowserState {
  return {
    browserSessionId: `browser-${appSessionId}`,
    appSessionId,
    url,
    viewport: { ...viewport },
    viewportMode,
    scroll: { x: 0, y: 0 },
  };
}

export function nativeSnapshot(url: string): BrowserSnapshot {
  return {
    url,
    title: 'Example',
    scroll: { x: 0, y: 0 },
    canGoBack: false,
    canGoForward: false,
  };
}

export function nativeSuccess(
  request: BrowserNativeRequest,
  snapshot = nativeSnapshot(request.action === 'open' ? request.url : 'about:blank'),
): BrowserNativeResult {
  return {
    requestId: request.requestId,
    appSessionId: request.appSessionId,
    browserSessionId: request.browserSessionId,
    ok: true,
    snapshot,
  };
}

type TimerCallback = (...args: unknown[]) => void;

interface NativeBrowserTimeout {
  timer?: ReturnType<typeof setTimeout>;
  callback: TimerCallback;
  args: unknown[];
  active: boolean;
}

export function observeNativeBrowserTimeouts() {
  const setTimeout = globalThis.setTimeout;
  const clearTimeout = globalThis.clearTimeout;
  const timeouts: NativeBrowserTimeout[] = [];

  Reflect.set(
    globalThis,
    'setTimeout',
    (callback: TimerCallback, delay?: number, ...args: unknown[]) => {
      const record: NativeBrowserTimeout = { callback, args, active: true };
      const timer = setTimeout(() => {
        record.active = false;
        callback(...args);
      }, delay);
      record.timer = timer;
      timeouts.push(record);
      return timer;
    },
  );
  Reflect.set(globalThis, 'clearTimeout', (timer: ReturnType<typeof setTimeout> | undefined) => {
    const record = timeouts.find((candidate) => candidate.timer === timer);
    if (record) record.active = false;
    clearTimeout(timer);
  });

  return {
    fireCurrent: () => {
      const record = timeouts.findLast((candidate) => candidate.active);
      if (!record) throw new Error('Missing native browser timeout.');
      record.active = false;
      clearTimeout(record.timer);
      record.callback(...record.args);
    },
    restore: () => {
      for (const record of timeouts) if (record.active) clearTimeout(record.timer);
      Reflect.set(globalThis, 'setTimeout', setTimeout);
      Reflect.set(globalThis, 'clearTimeout', clearTimeout);
    },
  };
}
