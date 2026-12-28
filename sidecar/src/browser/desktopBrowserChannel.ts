import type { BrowserNativeRequest, BrowserNativeResult } from '@droidex/protocol';
import {
  createDesktopRequestChannel,
  type DesktopChannelProcess,
} from '../desktopRequestChannel.js';
import { boundedInt } from '../values.js';

const BROWSER_REQUEST_TIMEOUT_MS = boundedInt(
  process.env.DROID_CONTROL_BROWSER_NATIVE_TIMEOUT_MS,
  12_000,
  1_000,
  60_000,
);

// Matches browserDevTools.cjs (5 s SCRIPT_MS + 1 s forced termination grace) so
// `evaluate` keeps the full base timeout for queued turns, navigation waits
// (up to 7.15 s), and the final snapshot.
const EVALUATE_SCRIPT_BUDGET_MS = 6_000;

export type RequestBrowser = (request: BrowserNativeRequest) => Promise<BrowserNativeResult>;

export type BrowserChannelProcess = DesktopChannelProcess;

/** The desktop app's main process owns the browser pages. */
export function createDesktopBrowserChannel(
  channel?: BrowserChannelProcess,
  timeoutMs = BROWSER_REQUEST_TIMEOUT_MS,
): RequestBrowser {
  const ask = createDesktopRequestChannel<BrowserNativeRequest, BrowserNativeResult>(
    {
      requestType: 'browser.request',
      resultType: 'browser.result',
      isResult: (result, id): result is BrowserNativeResult =>
        (result as Record<string, unknown>).requestId === id,
      // Waits and script execution get their own duration on top of the base
      // timeout (which covers queued turns, navigation waits, and the snapshot).
      limitMs: (request) =>
        timeoutMs +
        (request.action === 'wait' ? (request.waitMs ?? 0) : 0) +
        (request.action === 'evaluate' ? EVALUATE_SCRIPT_BUDGET_MS : 0),
      unavailableMessage: 'The browser is only available in the DROIDEX desktop app.',
      closedMessage: 'The DROIDEX browser closed before it answered.',
      lateMessage: ({ action }, seconds) =>
        `The browser gave no answer to ${action} in ${String(seconds)} seconds. The page may still be busy: read it, or reload it.`,
    },
    channel,
  );
  return (request) => ask({ id: request.requestId, request });
}
