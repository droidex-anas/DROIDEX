import type {
  BotActivityDetail,
  BotActivityRow,
  BotCommand,
  BotDecisionView,
  BotEvent,
  BotFileRow,
  BotHomeSettings,
  BotServerEvent,
  BotSnapshot,
  ClientCommand,
  ServerEvent,
} from '@droidex/protocol';
import { botCommandSchema, isServerEvent, serverWireMessage } from '@droidex/protocol/wire';
import { BotClient, type BotClientOptions, type BotTransport } from './client';

export const CODEX_LOGIN = { provider: 'codex' } as const;
const DROID_ALT_LOGIN = { provider: 'droid', droidProfile: 'alt' } as const;

export const HOME_SETTINGS: BotHomeSettings = {
  login: CODEX_LOGIN,
  modelId: 'gpt-6.2-sol',
  reasoningEffort: 'high',
};

export const makeDecision = (patch: Partial<BotDecisionView> = {}): BotDecisionView => ({
  id: 'd_1',
  revision: 2,
  commitmentId: 'c_1',
  subject: { kind: 'gate-request', chat: 'chat-1', toolCallId: 'tool-1', action: 'Merge PR 904' },
  gate: 'merge-to-main',
  state: 'open',
  createdAt: 3,
  ...patch,
});

export const makeActivityRow = (patch: Partial<BotActivityRow> = {}): BotActivityRow => ({
  commitmentId: 'c_1',
  revision: 4,
  title: 'Fix the auth test',
  sourceMessageId: 'm_1',
  status: 'needs-user',
  preview: 'Waiting for your merge decision.',
  criteria: [
    {
      id: 'k1',
      text: 'Required checks pass',
      evidence: 'ci',
      state: 'verified',
      fact: { evidenceId: 'e1', boundTo: '4f2c1e0', summary: '6/6 green', readAt: 5 },
    },
  ],
  blocker: { kind: 'decision', text: 'Merge needs you.', decisionId: 'd_1' },
  changedAt: 6,
  actions: [
    { command: 'bot.commitment.cancel', commitmentId: 'c_1', revision: 4 },
    { command: 'bot.chat.stop', chat: 'chat-1', epoch: 1 },
    { command: 'bot.decision.settle', decisionId: 'd_1', revision: 2 },
  ],
  outputs: [{ kind: 'library', artifactId: 'a1', version: 2 }],
  ...patch,
});

export const makeActivityDetail = (patch: Partial<BotActivityDetail> = {}): BotActivityDetail => ({
  ...makeActivityRow(),
  source: { text: 'Fix the auth test', at: 1 },
  timeline: [{ at: 2, kind: 'report', text: 'Done at 4f2c1e0', chat: 'chat-1' }],
  children: [
    {
      chat: 'chat-1',
      epoch: 1,
      role: 'writer',
      kind: 'implement',
      login: CODEX_LOGIN,
      modelId: 'gpt-6.2-sol',
      state: 'idle',
      title: 'Fix the auth test',
      branch: 'bot/fix-auth-test',
    },
  ],
  pullRequests: [
    {
      url: 'https://github.com/acme/app/pull/905',
      head: '4f2c1e0',
      state: 'open',
      ci: 'passed',
      owner: 'chat-1',
    },
  ],
  decisions: [makeDecision()],
  ...patch,
});

export const makeFileRow = (patch: Partial<BotFileRow> = {}): BotFileRow => ({
  ref: { kind: 'workspace', outputId: 'o_1', path: '/repo/NOTES.md' },
  title: 'Release notes',
  commitmentId: 'c_1',
  createdAt: 7,
  availability: 'available',
  ...patch,
});

export const makeSnapshot = (patch: Partial<BotSnapshot> = {}): BotSnapshot => ({
  botId: 'bot-1',
  seq: 9,
  paused: false,
  profile: { name: 'Scout', revision: 1 },
  instructions: { text: 'Prefer small PRs.', limit: 4_000, revision: 3 },
  home: {
    generation: 2,
    activeAppSessionId: 'home-1',
    settings: HOME_SETTINGS,
    settingsRevision: 5,
    busy: false,
    queued: [],
  },
  delegation: {
    logins: [
      { login: CODEX_LOGIN, enabled: true },
      { login: DROID_ALT_LOGIN, enabled: true },
    ],
    pins: [{ kind: 'review', login: { provider: 'claude' } }],
    depthModels: [{ login: CODEX_LOGIN, depth: 'deep', modelId: 'gpt-6.2-sol' }],
    workspaces: ['/repo'],
    unmetered: false,
    extraUsage: false,
    claudeShell: false,
    quotaShare: 90,
    revision: 1,
  },
  rules: {
    items: [{ id: 'rule-1', gate: 'deploy', workspace: '/repo', text: 'Staging only.' }],
    revision: 1,
  },
  quota: [
    {
      login: { provider: 'droid' },
      pool: 'standard',
      state: 'below',
      usedPercent: 40,
      observedAt: 8,
    },
  ],
  customize: [
    {
      provider: 'codex',
      logins: [{ login: CODEX_LOGIN, label: 'Codex', connected: true }],
      roles: [{ role: 'writer', proven: true, scope: 'Workspace write, no network' }],
      models: [{ id: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol', efforts: ['high', 'xhigh'] }],
    },
  ],
  decisions: [makeDecision()],
  activity: [makeActivityRow()],
  ...patch,
});

const wireRoundTrip = (payload: unknown): unknown => JSON.parse(JSON.stringify(payload));

export class FakeBotTransport implements BotTransport {
  connected = true;
  sent: BotCommand[] = [];
  private readonly eventListeners = new Set<(event: ServerEvent) => void>();
  private readonly reconnectListeners = new Set<() => void>();
  private readonly runtimeReplacedListeners = new Set<
    (live: ReadonlySet<string>, resent: ReadonlySet<string>) => void
  >();
  private bridgeSeq = 0;

  send(command: ClientCommand): boolean {
    const parsed = botCommandSchema.safeParse(wireRoundTrip(command));
    if (!parsed.success) {
      throw new Error(`Outgoing command failed wire schema: ${JSON.stringify(command)}`);
    }
    this.sent.push(parsed.data);
    return true;
  }

  sendIfConnected(command: ClientCommand): boolean {
    return this.connected && this.send(command);
  }

  subscribe(listener: (event: ServerEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  onReconnected(listener: () => void): () => void {
    this.reconnectListeners.add(listener);
    return () => {
      this.reconnectListeners.delete(listener);
    };
  }

  subscribeRuntimeReplaced(
    listener: (live: ReadonlySet<string>, resent: ReadonlySet<string>) => void,
  ): () => void {
    this.runtimeReplacedListeners.add(listener);
    return () => {
      this.runtimeReplacedListeners.delete(listener);
    };
  }

  emitReply(reply: Exclude<BotServerEvent, { type: 'bot.batch' }>): void {
    const wire = serverWireMessage(wireRoundTrip(reply));
    if (
      !wire ||
      wire.type === 'events.batch' ||
      wire.type === 'bridge.reset' ||
      wire.type === 'bridge.snapshot'
    ) {
      throw new Error(`Reply failed serverWireMessage: ${JSON.stringify(reply)}`);
    }
    this.emitRaw(wire);
  }

  emitBatch(seq: number, events: BotEvent[], botId = 'bot-1'): void {
    const bridgeSeq = ++this.bridgeSeq;
    const envelope = serverWireMessage(
      wireRoundTrip({
        type: 'events.batch',
        generation: 'gen-1',
        firstSeq: bridgeSeq,
        lastSeq: bridgeSeq,
        events: [{ seq: bridgeSeq, event: { type: 'bot.batch', botId, seq, events } }],
      }),
    );
    if (envelope?.type !== 'events.batch') {
      throw new Error(`Batch envelope failed serverWireMessage at seq ${String(seq)}`);
    }
    for (const entry of envelope.events) {
      if (!isServerEvent(entry.event)) {
        throw new Error(`Batch entry failed isServerEvent at seq ${String(seq)}`);
      }
      this.emitRaw(entry.event);
    }
  }

  replySnapshot(type: 'bot.open' | 'bot.snapshot', patch: Partial<BotSnapshot> = {}): void {
    this.emitReply({
      type: 'bot.snapshot',
      requestId: this.lastCommand(type).requestId,
      snapshot: makeSnapshot(patch),
    });
  }

  replyStale(
    type: BotCommand['type'],
    message: string,
    current: { revision?: number; epoch?: number; generation?: number; text?: string },
  ): void {
    this.emitReply({
      type: 'bot.result',
      requestId: this.lastCommand(type).requestId,
      ok: false,
      code: 'stale',
      message,
      current,
    });
  }

  emitRaw(event: unknown): void {
    for (const listener of this.eventListeners) {
      listener(event as ServerEvent);
    }
  }

  triggerReconnect(): void {
    this.connected = true;
    for (const listener of this.reconnectListeners) {
      listener();
    }
  }

  triggerRuntimeReplaced(resentRequestIds: readonly string[]): void {
    const resent = new Set(resentRequestIds);
    const live = new Set<string>();
    for (const listener of this.runtimeReplacedListeners) {
      listener(live, resent);
    }
  }

  lastCommand<Type extends BotCommand['type']>(type: Type): Extract<BotCommand, { type: Type }> {
    for (let i = this.sent.length - 1; i >= 0; i -= 1) {
      const cmd = this.sent[i];
      if (cmd.type === type) {
        return cmd as Extract<BotCommand, { type: Type }>;
      }
    }
    throw new Error(`No ${type} command sent.`);
  }

  listenerCount(): number {
    return (
      this.eventListeners.size + this.reconnectListeners.size + this.runtimeReplacedListeners.size
    );
  }
}

export async function openClient(
  snapshotPatch: Partial<BotSnapshot> = {},
  options?: BotClientOptions,
): Promise<{ transport: FakeBotTransport; client: BotClient }> {
  const transport = new FakeBotTransport();
  const client = new BotClient(transport, options);
  const openPromise = client.open();
  transport.replySnapshot('bot.open', snapshotPatch);
  await openPromise;
  return { transport, client };
}
