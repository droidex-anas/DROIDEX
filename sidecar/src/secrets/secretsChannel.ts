import {
  OUTSIDE_CHAT_ACCESS,
  type OutsideChatAccess,
  type OutsideClient,
  type SecretDecision,
  type SecretService,
  type SecretSummary,
} from '@droidex/protocol';

// The desktop app's main process owns the secret vault and every decision the
// user makes about it. This is the sidecar's end of their private process
// channel: a `secrets.request` goes out under its own id and is answered by a
// `secrets.result` with that id, and main announces each decision it applied
// with an unsolicited `secrets.decision`. It also tells the sidecar when the
// endpoint for agents outside DROIDEX should listen, and when one of them was
// disconnected. Nothing here ever reaches the bridge.

const REQUEST_TIMEOUT_MS = 10_000;
const UNAVAILABLE = 'Secrets need the DROIDEX desktop app.';

/** Who opened a card: a chat in DROIDEX, or a connected agent outside it. */
export type SecretOwner = { appSessionId: string } | { clientId: string };

export type SecretsOp =
  | ({
      kind: 'open-request';
      requestId: string;
      name: string;
      label: string;
      service: SecretService;
      reason: string;
      /** The value, when the user already gave it in the chat. */
      pasted?: string;
    } & SecretOwner)
  | ({
      kind: 'open-run';
      requestId: string;
      argv: string[];
      resolvedPath: string;
      secrets: string[];
      stdin?: string;
      cwd: string;
    } & SecretOwner)
  | ({ kind: 'open-connection'; requestId: string; name: string; url: string } & SecretOwner)
  | { kind: 'take-connection'; requestId: string }
  | { kind: 'open-sign-in'; requestId: string; browserSessionId: string; origin: string }
  | { kind: 'take-values'; requestId: string }
  | { kind: 'cancel'; requestId: string }
  | { kind: 'list' }
  | { kind: 'identify-client'; token: string }
  | { kind: 'outside-watch' }
  | { kind: 'outside-status'; error?: string };

/** What a program's config gets in place of the API's address and the key. */
export interface ProgramSettings {
  baseUrl: string;
  apiKey: string;
}

interface SecretsResults {
  'open-request': { exists: boolean; saved: SecretSummary[] };
  'open-run': Record<string, never>;
  /** `settings` when the user already allowed this secret with this site. */
  'open-connection': { settings: ProgramSettings | null; host: string; service: SecretService };
  'take-connection': { settings: ProgramSettings };
  'open-sign-in': Record<string, never>;
  'take-values': { values: Record<string, string> };
  cancel: Record<string, never>;
  list: { secrets: SecretSummary[] };
  'identify-client': { client: OutsideClient | null };
  'outside-watch': Record<string, never>;
  'outside-status': Record<string, never>;
}

/** What main tells the sidecar about agents outside DROIDEX, unasked. */
export type OutsideChange =
  | { type: 'listen'; port: number | null }
  | { type: 'revoked'; clientId: string }
  | { type: 'chat-access'; clientId: string; chatAccess: OutsideChatAccess };

type OpKind = SecretsOp['kind'];

export interface SecretsChannel {
  request<K extends OpKind>(op: Extract<SecretsOp, { kind: K }>): Promise<SecretsResults[K]>;
  /**
   * The user's decision on an open card, or 'timeout' when none came
   * within `ms`. A decision that arrives while nobody waits is kept until the
   * next wait or until the request is cancelled.
   */
  waitForDecision(
    requestId: string,
    ms: number,
    signal: AbortSignal,
  ): Promise<SecretDecision | 'timeout'>;
  /** Hears of each decision that is kept because nobody waits for it. */
  onKeptDecision(listener: (requestId: string) => void): void;
}

/** The real channel to main, which also tells the endpoint for outside agents what changed. */
export interface DesktopSecretsChannel extends SecretsChannel {
  onOutsideChange(listener: (change: OutsideChange) => void): void;
}

export type SecretsChannelProcess = Pick<NodeJS.Process, 'send' | 'connected'> &
  Pick<NodeJS.EventEmitter, 'on'>;

interface PendingRequest {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

type DecisionSlot =
  | { state: 'open'; wake?: (decision: SecretDecision) => void }
  | { state: 'decided'; decision: SecretDecision };

export function createSecretsChannel(
  channel: SecretsChannelProcess = process,
  timeoutMs = REQUEST_TIMEOUT_MS,
): DesktopSecretsChannel {
  const pending = new Map<string, PendingRequest>();
  // Only open cards get a slot, so a stray decision for an
  // id nobody opened is dropped rather than kept forever.
  const decisions = new Map<string, DecisionSlot>();
  const outsideListeners: ((change: OutsideChange) => void)[] = [];
  const keptListeners: ((requestId: string) => void)[] = [];
  let nextId = 0;

  function settle(id: string): PendingRequest | undefined {
    const entry = pending.get(id);
    if (!entry) return undefined;
    pending.delete(id);
    clearTimeout(entry.timer);
    return entry;
  }

  channel.on('message', (message: unknown) => {
    if (!message || typeof message !== 'object') return;
    const record = message as Record<string, unknown>;
    if (record.type === 'secrets.result' && typeof record.id === 'string') {
      const entry = settle(record.id);
      if (!entry) return;
      if (record.ok === true) entry.resolve(record.result);
      else entry.reject(new Error(String(record.error)));
      return;
    }
    if (record.type === 'secrets.decision' && typeof record.requestId === 'string') {
      const decision = parseDecision(record.decision);
      const slot = decisions.get(record.requestId);
      if (!decision || slot?.state !== 'open') return;
      if (slot.wake) slot.wake(decision);
      else {
        decisions.set(record.requestId, { state: 'decided', decision });
        for (const listener of keptListeners) listener(record.requestId);
      }
      return;
    }
    const change = parseOutsideChange(record);
    if (change) for (const listener of outsideListeners) listener(change);
  });
  channel.on('disconnect', () => {
    for (const id of [...pending.keys()]) {
      settle(id)?.reject(new Error('The DROIDEX desktop app closed before it answered.'));
    }
  });

  function send<K extends OpKind>(op: Extract<SecretsOp, { kind: K }>): Promise<SecretsResults[K]> {
    const sendMessage = channel.send?.bind(channel);
    if (!sendMessage || !channel.connected) return Promise.reject(new Error(UNAVAILABLE));
    const id = `secrets-${String(process.pid)}-${String(nextId++)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        settle(id)?.reject(new Error('The DROIDEX desktop app did not answer in time.'));
      }, timeoutMs);
      pending.set(id, { resolve: resolve as (result: unknown) => void, reject, timer });
      try {
        sendMessage({ type: 'secrets.request', id, op }, (error) => {
          if (error) settle(id)?.reject(error);
        });
      } catch (error) {
        settle(id)?.reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  return {
    async request(op) {
      const sent: SecretsOp = op;
      const opens =
        sent.kind === 'open-request' ||
        sent.kind === 'open-run' ||
        sent.kind === 'open-connection' ||
        sent.kind === 'open-sign-in';
      // Set before sending, so a cancel sent while the open is on its way wins.
      if (opens) decisions.set(sent.requestId, { state: 'open' });
      if (sent.kind === 'cancel') decisions.delete(sent.requestId);
      try {
        const result = await send(op);
        // Answered already, so no card waits for a decision.
        if (
          (sent.kind === 'open-request' && (result as SecretsResults['open-request']).exists) ||
          (sent.kind === 'open-connection' &&
            (result as SecretsResults['open-connection']).settings)
        )
          decisions.delete(sent.requestId);
        return result;
      } catch (error) {
        if (opens) decisions.delete(sent.requestId);
        throw error;
      }
    },

    waitForDecision(requestId, ms, signal) {
      const slot = decisions.get(requestId);
      if (!slot) return Promise.reject(new Error('This secret request is no longer open.'));
      if (slot.state === 'decided') {
        decisions.delete(requestId);
        return Promise.resolve(slot.decision);
      }
      if (slot.wake) return Promise.reject(new Error('A call is already waiting on this card.'));
      return new Promise((resolve, reject) => {
        const finish = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          if (decisions.get(requestId) === slot) delete slot.wake;
        };
        const onAbort = () => {
          finish();
          reject(signal.reason instanceof Error ? signal.reason : new Error('Cancelled.'));
        };
        const timer = setTimeout(() => {
          finish();
          resolve('timeout');
        }, ms);
        slot.wake = (decision) => {
          finish();
          decisions.delete(requestId);
          resolve(decision);
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      });
    },

    onKeptDecision(listener) {
      keptListeners.push(listener);
    },

    onOutsideChange(listener) {
      outsideListeners.push(listener);
    },
  };
}

function parseOutsideChange(record: Record<string, unknown>): OutsideChange | undefined {
  if (record.type === 'secrets.outside' && (record.port === null || isPort(record.port)))
    return { type: 'listen', port: record.port };
  if (record.type === 'secrets.client-revoked' && typeof record.clientId === 'string')
    return { type: 'revoked', clientId: record.clientId };
  if (record.type === 'secrets.client-chat-access' && typeof record.clientId === 'string') {
    const chatAccess = OUTSIDE_CHAT_ACCESS.find((access) => access === record.chatAccess);
    if (chatAccess) return { type: 'chat-access', clientId: record.clientId, chatAccess };
  }
  return undefined;
}

function isPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value < 65536;
}

function parseDecision(value: unknown): SecretDecision | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const decision = value as Record<string, unknown>;
  if (decision.kind === 'granted' && typeof decision.name === 'string')
    return { kind: 'granted', name: decision.name };
  if (decision.kind === 'declined') return { kind: 'declined' };
  if (decision.kind === 'approved') return { kind: 'approved' };
  if (decision.kind === 'signed-in') return { kind: 'signed-in', reload: decision.reload === true };
  return undefined;
}
