// The desktop app's main process spawns this process with a private IPC
// channel. A request goes out under its own id and is answered by a result with
// that id. Nothing is ever resent: a request still waiting when the channel
// closes, or past its limit, fails, and a late answer is dropped.

export type DesktopChannelProcess = Pick<NodeJS.Process, 'on' | 'send' | 'connected'>;

interface Pending<Result> {
  resolve: (result: Result) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface DesktopRequestKind<Request, Result> {
  requestType: string;
  resultType: string;
  isResult: (result: object, id: string) => result is Result & object;
  /** How long an answer to this request may take. */
  limitMs: (request: Request) => number;
  unavailableMessage: string;
  closedMessage: string;
  lateMessage: (request: Request, seconds: number) => string;
}

/** What main is sent: the request, and whatever says who asks. */
interface DesktopMessage<Request> {
  id: string;
  request: Request;
  appSessionId?: string;
}

export function createDesktopRequestChannel<Request, Result>(
  kind: DesktopRequestKind<Request, Result>,
  channel: DesktopChannelProcess = process,
): (message: DesktopMessage<Request>) => Promise<Result> {
  const pending = new Map<string, Pending<Result>>();

  function settle(id: string): Pending<Result> | undefined {
    const entry = pending.get(id);
    if (!entry) return undefined;
    pending.delete(id);
    clearTimeout(entry.timer);
    return entry;
  }

  channel.on('message', (message: unknown) => {
    if (!message || typeof message !== 'object') return;
    const { type, id, result } = message as Record<string, unknown>;
    if (type !== kind.resultType || typeof id !== 'string') return;
    if (result && typeof result === 'object' && kind.isResult(result, id))
      settle(id)?.resolve(result);
  });
  channel.on('disconnect', () => {
    for (const id of [...pending.keys()]) settle(id)?.reject(new Error(kind.closedMessage));
  });

  return (message) => {
    const { id, request } = message;
    const send = channel.send?.bind(channel);
    if (!send || !channel.connected) return Promise.reject(new Error(kind.unavailableMessage));
    const timeoutMs = kind.limitMs(request);
    // Main gets the expiry too, so time spent in transit counts against it.
    const expiresAt = Date.now() + timeoutMs;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        settle(id)?.reject(new Error(kind.lateMessage(request, timeoutMs / 1000)));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        send({ type: kind.requestType, ...message, timeoutMs, expiresAt }, (error) => {
          if (error) settle(id)?.reject(error);
        });
      } catch (error) {
        settle(id)?.reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  };
}
