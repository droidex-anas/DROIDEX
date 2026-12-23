import type { BrowserNativeRequest, BrowserNativeResult } from '@droidex/protocol';
import { boundedInt } from '../values.js';

// The desktop app's main process owns the browser pages, and spawns this
// process with a private IPC channel. A request goes out under its own id and
// is answered by a `browser.result` with that id. Nothing is ever resent: a
// request still waiting when the channel closes, or past its timeout, fails,
// and a late answer is dropped.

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

export type BrowserChannelProcess = Pick<NodeJS.Process, 'on' | 'send' | 'connected'>;

interface Pending {
  resolve: (result: BrowserNativeResult) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function createDesktopBrowserChannel(
  channel: BrowserChannelProcess = process,
  timeoutMs = BROWSER_REQUEST_TIMEOUT_MS,
): RequestBrowser {
  const pending = new Map<string, Pending>();

  function settle(id: string): Pending | undefined {
    const entry = pending.get(id);
    if (!entry) return undefined;
    pending.delete(id);
    clearTimeout(entry.timer);
    return entry;
  }

  channel.on('message', (message: unknown) => {
    if (!isBrowserResult(message)) return;
    settle(message.id)?.resolve(message.result);
  });
  channel.on('disconnect', () => {
    for (const id of [...pending.keys()]) {
      settle(id)?.reject(new Error('The DROIDEX browser closed before it answered.'));
    }
  });

  return (request) => {
    const send = channel.send?.bind(channel);
    if (!send || !channel.connected) {
      return Promise.reject(new Error('The browser is only available in the DROIDEX desktop app.'));
    }
    // Waits and script execution get their own duration on top of the base
    // timeout (which covers queued turns, navigation waits, and the snapshot).
    // Main gets the expiry too, so time spent in transit counts against it.
    const limitMs =
      timeoutMs +
      (request.action === 'wait' ? (request.waitMs ?? 0) : 0) +
      (request.action === 'evaluate' ? EVALUATE_SCRIPT_BUDGET_MS : 0);
    const expiresAt = Date.now() + limitMs;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        settle(request.requestId)?.reject(
          new Error(
            `The browser gave no answer to ${request.action} in ${String(limitMs / 1000)} seconds. The page may still be busy: read it, or reload it.`,
          ),
        );
      }, limitMs);
      pending.set(request.requestId, { resolve, reject, timer });
      try {
        send(
          {
            type: 'browser.request',
            id: request.requestId,
            request,
            timeoutMs: limitMs,
            expiresAt,
          },
          (error) => {
            if (error) settle(request.requestId)?.reject(error);
          },
        );
      } catch (error) {
        settle(request.requestId)?.reject(
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    });
  };
}

function isBrowserResult(
  message: unknown,
): message is { type: 'browser.result'; id: string; result: BrowserNativeResult } {
  if (!message || typeof message !== 'object') return false;
  const { type, id, result } = message as Record<string, unknown>;
  return (
    type === 'browser.result' &&
    typeof id === 'string' &&
    !!result &&
    typeof result === 'object' &&
    (result as Record<string, unknown>).requestId === id
  );
}
