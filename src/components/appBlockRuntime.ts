import { appColorScheme } from '../lib/colorScheme';
import { DEFAULT_THEME } from '../lib/theme';
import { STATUS_COLORS } from '../lib/themeTokens';

// A started App reports its height as soon as it renders. If one never does,
// the frame is revealed at its default height instead of staying hidden behind
// the build surface forever.
export const APP_BUILD_TIMEOUT_MS = 2_000;

interface AppHeightScheduler {
  schedule: (height: number) => void;
  cancel: () => void;
}

// Folds a burst of height reports into one application, keeping the newest.
// Deliberately not an animation frame: a hidden or minimized host window runs
// none, and the frame stays behind its build surface until a height lands.
export function createAppHeightScheduler(
  applyHeight: (height: number) => void,
): AppHeightScheduler {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: number | undefined;
  return {
    schedule(height) {
      pending = height;
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (pending === undefined) return;
        const next = pending;
        pending = undefined;
        applyHeight(next);
      });
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = undefined;
      pending = undefined;
    },
  };
}

export const DEFAULT_APP_HEIGHT = 360;
const MIN_APP_HEIGHT = 1;
const MAX_APP_HEIGHT = 12_000;
const MAX_APP_MATH_CHARS = 20_000;
const MAX_APP_MATH_REQUESTS = 64;
const MAX_APP_PROMPT_CHARS = 2_000;
export const MAX_APP_ERROR_CHARS = 500;

export interface AppBlockMathRequest {
  requestId: string;
  latex: string;
  displayMode: boolean;
}

export interface AppBlockTheme {
  colorScheme: 'light' | 'dark';
  background: string;
  surface: string;
  foreground: string;
  muted: string;
  border: string;
  accent: string;
  success: string;
  warning: string;
  danger: string;
}

export interface AppBridgeGuard {
  acceptHeight: (height: number) => boolean;
  startMath: () => boolean;
  fail: () => void;
}

export interface AppBridgeSession {
  token: string;
  guard: AppBridgeGuard;
}

export function createAppBridgeGuard(mathBudget = MAX_APP_MATH_REQUESTS): AppBridgeGuard {
  let lastHeight: number | undefined;
  let mathStarted = 0;
  let failed = false;
  return {
    acceptHeight(height) {
      if (failed) return false;
      if (height === lastHeight) return false;
      lastHeight = height;
      return true;
    },
    startMath() {
      if (failed || mathStarted >= mathBudget) return false;
      mathStarted += 1;
      return true;
    },
    fail() {
      failed = true;
    },
  };
}

export function createAppBridgeSession(): AppBridgeSession {
  return {
    token: crypto.randomUUID(),
    guard: createAppBridgeGuard(),
  };
}

export const DEFAULT_APP_THEME: AppBlockTheme = {
  colorScheme: 'dark',
  background: DEFAULT_THEME.dark.bg,
  surface: DEFAULT_THEME.dark.surface,
  foreground: DEFAULT_THEME.dark.fg,
  muted: '#9a9a9a',
  border: DEFAULT_THEME.dark.border,
  accent: DEFAULT_THEME.dark.accent,
  success: STATUS_COLORS.success.dark,
  warning: STATUS_COLORS.warning.dark,
  danger: STATUS_COLORS.danger.dark,
};

const SAFE_COLOR =
  /^(#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})|rgba?\([\d.,\s%/]+\)|hsla?\([\d.,\s%/]+\))$/i;

function safeColor(value: string, fallback: string): string {
  const color = value.trim();
  return SAFE_COLOR.test(color) ? color : fallback;
}

export function currentAppBlockTheme(): AppBlockTheme {
  if (typeof document === 'undefined') return DEFAULT_APP_THEME;
  const styles = getComputedStyle(document.documentElement);
  const color = (name: string, fallback: string) =>
    safeColor(styles.getPropertyValue(name), fallback);
  const background = color('--bg', DEFAULT_APP_THEME.background);
  return {
    colorScheme: appColorScheme(background),
    background,
    surface: color('--surface', DEFAULT_APP_THEME.surface),
    foreground: color('--text', DEFAULT_APP_THEME.foreground),
    muted: color('--text-secondary', DEFAULT_APP_THEME.muted),
    border: color('--divider', DEFAULT_APP_THEME.border),
    accent: color('--accent', DEFAULT_APP_THEME.accent),
    success: color('--success', DEFAULT_APP_THEME.success),
    warning: color('--warning', DEFAULT_APP_THEME.warning),
    danger: color('--danger', DEFAULT_APP_THEME.danger),
  };
}

export function normalizeAppBlockHeight(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_APP_HEIGHT;
  return Math.min(MAX_APP_HEIGHT, Math.max(MIN_APP_HEIGHT, Math.ceil(value)));
}

function appBridgeMessageMatches(
  data: unknown,
  instanceId: string,
  bridgeToken?: string,
): data is Record<string, unknown> {
  if (typeof data !== 'object' || data === null) return false;
  if (!('instanceId' in data) || data.instanceId !== instanceId) return false;
  return bridgeToken === undefined || ('bridgeToken' in data && data.bridgeToken === bridgeToken);
}

export function appBlockErrorFromMessage(
  data: unknown,
  instanceId: string,
  bridgeToken: string,
): string | undefined {
  if (!appBridgeMessageMatches(data, instanceId, bridgeToken)) return undefined;
  if (!('type' in data) || data.type !== 'droidex:app-error') return undefined;
  if (!('message' in data) || typeof data.message !== 'string') return undefined;
  const message = data.message.trim();
  if (!message || message.length > MAX_APP_ERROR_CHARS) return undefined;
  return message;
}

export type AppBlockStartupState = 'waiting' | 'ready' | 'failed';

export interface AppBlockStartupTransition {
  state: AppBlockStartupState;
  error?: string;
}

export function appBlockStartupTransition(
  state: AppBlockStartupState,
  data: unknown,
  instanceId: string,
  bridgeToken: string,
): AppBlockStartupTransition {
  if (state !== 'waiting') return { state };
  const error = appBlockErrorFromMessage(data, instanceId, bridgeToken);
  if (error) return { state: 'failed', error };
  if (appBlockReadyFromMessage(data, instanceId, bridgeToken)) return { state: 'ready' };
  return { state };
}

export function appBlockReadyFromMessage(
  data: unknown,
  instanceId: string,
  bridgeToken: string,
): boolean {
  return (
    appBridgeMessageMatches(data, instanceId, bridgeToken) &&
    'type' in data &&
    data.type === 'droidex:app-ready'
  );
}

// Escape pressed inside the frame never reaches the host document, so the App
// forwards the keys it did not handle itself.
export function appBlockEscapeFromMessage(
  data: unknown,
  instanceId: string,
  bridgeToken: string,
): boolean {
  return (
    appBridgeMessageMatches(data, instanceId, bridgeToken) &&
    'type' in data &&
    data.type === 'droidex:escape'
  );
}

/** Where the clicks on an App's buttons arrive. The frame sends it before any App script runs. */
export function appBlockPromptPort(
  event: MessageEvent,
  instanceId: string,
  bridgeToken: string,
): MessagePort | undefined {
  const data: unknown = event.data;
  if (!appBridgeMessageMatches(data, instanceId, bridgeToken)) return undefined;
  return 'type' in data && data.type === 'droidex:prompt-port' ? event.ports[0] : undefined;
}

/** The words a button in the App puts in the composer. */
export function appBlockPrompt(words: unknown): string | undefined {
  if (typeof words !== 'string') return undefined;
  return words.trim().slice(0, MAX_APP_PROMPT_CHARS) || undefined;
}

export function appBlockHeightFromMessage(
  data: unknown,
  instanceId: string,
  bridgeToken?: string,
): number | undefined {
  if (!appBridgeMessageMatches(data, instanceId, bridgeToken)) return undefined;
  if (!('type' in data) || data.type !== 'droidex:app-height') return undefined;
  if (!('height' in data) || typeof data.height !== 'number' || !Number.isFinite(data.height)) {
    return undefined;
  }
  return normalizeAppBlockHeight(data.height);
}

export function appBlockMathRequestFromMessage(
  data: unknown,
  instanceId: string,
  bridgeToken?: string,
): AppBlockMathRequest | undefined {
  if (!appBridgeMessageMatches(data, instanceId, bridgeToken)) return undefined;
  if (!('type' in data) || data.type !== 'droidex:render-math') return undefined;
  if (
    !('requestId' in data) ||
    typeof data.requestId !== 'string' ||
    data.requestId.length === 0 ||
    data.requestId.length > 128
  ) {
    return undefined;
  }
  if (
    !('latex' in data) ||
    typeof data.latex !== 'string' ||
    data.latex.length === 0 ||
    data.latex.length > MAX_APP_MATH_CHARS
  ) {
    return undefined;
  }
  if (!('displayMode' in data) || typeof data.displayMode !== 'boolean') return undefined;
  return { requestId: data.requestId, latex: data.latex, displayMode: data.displayMode };
}

export async function renderAppBlockMath(request: AppBlockMathRequest): Promise<string> {
  const { renderToString } = await import('katex');
  return renderToString(request.latex, {
    displayMode: request.displayMode,
    output: 'mathml',
    throwOnError: false,
    strict: 'ignore',
    trust: false,
  });
}
