import type {
  BrowserColorScheme,
  BrowserNativeActionPayload,
  BrowserNativeOkResult,
  BrowserNativeRequest,
  BrowserNativeResult,
  BrowserElementInspection,
  BrowserConsoleEvent,
  BrowserNetworkEvent,
  BrowserViewport,
  BrowserViewportMode,
} from '@droidex/protocol';
import type { BrowserRuntime } from './BrowserSessionManager.js';
import type {
  BrowserActionResult,
  BrowserClickOptions,
  BrowserConfirm,
  BrowserFillOptions,
  BrowserPressOptions,
  BrowserReadOptions,
  BrowserScreenshot,
  BrowserScreenshotOptions,
  BrowserTarget,
  BrowserTextRange,
  BrowserTypeOptions,
  BrowserWaitCondition,
  ScrollDirection,
} from './types.js';

export interface NativeBrowserRuntimeOptions {
  browserSessionId: string;
  appSessionId: string;
  viewport: BrowserViewport;
  request: (request: BrowserNativeRequest) => Promise<BrowserNativeResult>;
  nextRequestId?: () => string;
}

export class NativeBrowserRuntime implements BrowserRuntime {
  private viewport: BrowserViewport;

  constructor(private readonly options: NativeBrowserRuntimeOptions) {
    this.viewport = options.viewport;
  }

  async open(url: string, options: BrowserConfirm = {}): Promise<BrowserActionResult> {
    return this.resultFrom(await this.send({ action: 'open', url, ...options }), url);
  }

  async reload(options: BrowserConfirm = {}): Promise<BrowserActionResult> {
    return this.act({ action: 'reload', ...options });
  }

  async goBack(options: BrowserConfirm = {}): Promise<BrowserActionResult> {
    return this.act({ action: 'goBack', ...options });
  }

  async goForward(options: BrowserConfirm = {}): Promise<BrowserActionResult> {
    return this.act({ action: 'goForward', ...options });
  }

  async setViewport(viewport: BrowserViewport, viewportMode: BrowserViewportMode): Promise<void> {
    this.requireOk(
      await this.send({ action: 'resize', viewport, viewportMode }),
      'Native browser resize failed.',
    );
    this.viewport = viewport;
  }

  async setColorScheme(colorScheme: BrowserColorScheme): Promise<void> {
    this.requireOk(
      await this.send({ action: 'colorScheme', colorScheme }),
      'Native browser scheme change failed.',
    );
  }

  async screenshot(options: BrowserScreenshotOptions = {}): Promise<BrowserScreenshot> {
    const result = this.requireOk(
      await this.send({ action: 'screenshot', ...options }),
      'Native browser screenshot failed.',
    );
    if (!result.image || !result.mimeType)
      throw new Error('Native browser did not return a screenshot.');
    return { image: result.image, mimeType: result.mimeType, text: result.text ?? '' };
  }

  async readPage(options: BrowserReadOptions = {}): Promise<string> {
    return this.textFrom(await this.send({ action: 'readPage', ...options }));
  }

  async readText(range: BrowserTextRange = {}): Promise<string> {
    return this.textFrom(await this.send({ action: 'readText', ...range }));
  }

  async find(query: string): Promise<{ text: string; matches: number }> {
    const result = this.requireOk(
      await this.send({ action: 'find', query }),
      'Native browser read failed.',
    );
    return { text: result.text ?? '', matches: result.matches ?? 0 };
  }

  async changes(): Promise<string> {
    return this.textFrom(await this.send({ action: 'changes' }));
  }

  async click(
    target: BrowserTarget,
    options: BrowserClickOptions = {},
  ): Promise<BrowserActionResult> {
    return this.act({ action: 'click', ...target, ...options });
  }

  async drag(
    from: BrowserTarget,
    to: BrowserTarget,
    options: BrowserConfirm = {},
  ): Promise<BrowserActionResult> {
    return this.act({ action: 'drag', ...from, to, ...options });
  }

  async hover(target: BrowserTarget): Promise<BrowserActionResult> {
    return this.act({ action: 'hover', ...target });
  }

  async fill(
    ref: string,
    value: string,
    options: BrowserFillOptions = {},
  ): Promise<BrowserActionResult> {
    return this.act({ action: 'fill', ref, value, ...options });
  }

  async type(text: string, options: BrowserTypeOptions = {}): Promise<BrowserActionResult> {
    return this.act({ action: 'type', text, ...options });
  }

  async press(key: string, options: BrowserPressOptions = {}): Promise<BrowserActionResult> {
    return this.act({ action: 'press', key, ...options });
  }

  async scroll(
    direction: ScrollDirection | undefined,
    pixels: number | undefined,
    target: BrowserTarget,
  ): Promise<BrowserActionResult> {
    return this.act({ action: 'scroll', direction, pixels, ...target });
  }

  async inspect(target: { ref: string } | { selector: string }): Promise<BrowserElementInspection> {
    const result = this.requireOk(
      await this.send({ action: 'inspect', ...target }),
      'Native browser inspection failed.',
    );
    if (!result.inspection) throw new Error('Native browser returned no element inspection.');
    return result.inspection;
  }

  async network(): Promise<BrowserNetworkEvent[]> {
    return (
      this.requireOk(
        await this.send({ action: 'network' }),
        'Native browser network inspection failed.',
      ).networkEvents ?? []
    );
  }

  async console(): Promise<BrowserConsoleEvent[]> {
    return (
      this.requireOk(
        await this.send({ action: 'console' }),
        'Native browser console inspection failed.',
      ).consoleEvents ?? []
    );
  }

  async awaitViewport(viewport: BrowserViewport): Promise<BrowserActionResult> {
    return this.resultFrom(await this.send({ action: 'awaitViewport', viewport }));
  }

  async wait(condition: BrowserWaitCondition): Promise<BrowserActionResult> {
    return this.act({ action: 'wait', ...condition });
  }

  async evaluate(script: string): Promise<BrowserActionResult> {
    return this.act({ action: 'evaluate', script });
  }

  async fillCredentials(): Promise<BrowserActionResult> {
    return this.act({ action: 'fillCredentials' });
  }

  async handOver(userControl: boolean): Promise<BrowserNativeOkResult['address']> {
    return this.requireOk(
      await this.send({ action: 'handOver', userControl }),
      'Native browser hand-over failed.',
    ).address;
  }

  async close(): Promise<void> {
    await this.send({ action: 'close' }).catch(() => undefined);
  }

  private async act(input: BrowserNativeActionPayload): Promise<BrowserActionResult> {
    return this.resultFrom(await this.send(input));
  }

  private send(input: BrowserNativeActionPayload): Promise<BrowserNativeResult> {
    return this.options.request({
      requestId:
        this.options.nextRequestId?.() ??
        `native-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
      appSessionId: this.options.appSessionId,
      browserSessionId: this.options.browserSessionId,
      viewport: this.viewport,
      ...input,
    });
  }

  private requireOk(result: BrowserNativeResult, fallbackMessage: string): BrowserNativeOkResult {
    if (!result.ok) throw new Error(result.error || fallbackMessage);
    return result;
  }

  private resultFrom(result: BrowserNativeResult, fallbackUrl?: string): BrowserActionResult {
    const ok = this.requireOk(result, 'Native browser action failed.');
    const text = ok.text ?? '';
    if (ok.snapshot)
      return { snapshot: ok.snapshot, text, scrolled: ok.scrolled, signIn: ok.signIn };
    if (!fallbackUrl)
      throw new Error('Native browser action completed without a fresh page snapshot.');
    return {
      snapshot: { url: fallbackUrl, scroll: { x: 0, y: 0 }, canGoBack: false, canGoForward: false },
      text,
    };
  }

  private textFrom(result: BrowserNativeResult): string {
    return this.requireOk(result, 'Native browser read failed.').text ?? '';
  }
}
