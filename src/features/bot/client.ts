import {
  isRecord,
  type BotActivityDetail,
  type BotActivityRow,
  type BotCommand,
  type BotCommitmentStatus,
  type BotDecisionChoice,
  type BotDecisionView,
  type BotEvent,
  type BotFileRef,
  type BotFileRow,
  type BotHomeMessage,
  type BotHomeSettings,
  type BotReply,
  type BotServerEvent,
  type BotSnapshot,
  type ClientCommand,
  type ServerEvent,
} from '@droidex/protocol';
import { botCommandSchema, botReplyTable, botServerEventTable } from '@droidex/protocol/wire';
import { bridge } from '../../lib/bridge';

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const MAX_STALLED_GAP_REFETCHES = 2;

type BotBatch = Extract<BotServerEvent, { type: 'bot.batch' }>;
type BotResultFailureReply = Extract<BotReply, { type: 'bot.result'; ok: false }>;
type BotHomeSettingsReply = Extract<BotReply, { type: 'bot.home.settings' }>;
type BotChangedFields = Extract<BotEvent, { kind: 'changed' }>['changes'];
type CommandInput<Type extends BotCommand['type']> = Omit<
  Extract<BotCommand, { type: Type }>,
  'type' | 'requestId'
>;

const ACTIVE_DECISION_STATES = new Set<BotDecisionView['state']>([
  'open',
  'deferred',
  'settling',
  'stale',
]);

export type BotClientStatus = 'idle' | 'loading' | 'ready' | 'error';

export type BotClientErrorCode =
  | 'disconnected'
  | 'timeout'
  | 'invalid-command'
  | 'invalid-response'
  | 'unsupported-command'
  | 'runtime-replaced'
  | 'disposed'
  | 'command-failed';

export class BotClientError extends Error {
  readonly code: BotClientErrorCode;

  constructor(code: BotClientErrorCode, message: string) {
    super(message);
    this.name = 'BotClientError';
    this.code = code;
  }
}

export type BotFailureCode = BotResultFailureReply['code'];
export type BotStaleCurrent = NonNullable<BotResultFailureReply['current']>;

export interface BotCommandFailure {
  ok: false;
  code: BotFailureCode;
  message: string;
  current?: BotStaleCurrent;
}

export type BotCommandOutcome<T extends object> = ({ ok: true } & T) | BotCommandFailure;

export interface BotHomePage {
  messages: BotHomeMessage[];
  nextCursor?: string;
}

export interface BotHomeSettingsReceipt {
  requestId: string;
  fields: BotHomeSettingsReply['fields'];
  confirmed?: BotHomeSettings;
}

export type BotFileOpenResult =
  | {
      availability: 'available';
      ref: BotFileRef;
      path?: string;
      changedSince?: true;
    }
  | {
      availability: 'missing';
      ref: BotFileRef;
    }
  | {
      availability: 'revoked';
      ref: BotFileRef;
    };

export interface BotClientState {
  status: BotClientStatus;
  syncing: boolean;
  snapshot: BotSnapshot | null;
  homeMessages: readonly BotHomeMessage[];
  homeLoaded: boolean;
  homeNextCursor: string | undefined;
  files: readonly BotFileRow[];
  filesLoaded: boolean;
  activityDetails: Readonly<Record<string, BotActivityDetail>>;
  error: string | null;
}

export interface BotTransport {
  send(command: ClientCommand): boolean;
  sendIfConnected?(command: ClientCommand): boolean;
  subscribe(listener: (event: ServerEvent) => void): () => void;
  onReconnected?(listener: () => void): () => void;
  subscribeRuntimeReplaced?(
    listener: (
      liveAppSessionIds: ReadonlySet<string>,
      resentRequestIds: ReadonlySet<string>,
    ) => void,
  ): () => void;
}

export interface BotClientOptions {
  requestTimeoutMs?: number;
  onValidationError?: (message: string, raw: unknown) => void;
}

interface PendingRequest {
  expectedReply: BotReply['type'];
  resolve: (reply: BotReply) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof globalThis.setTimeout>;
}

type SnapshotCommandType = 'bot.open' | 'bot.snapshot';

interface SnapshotWaiter {
  resolve: (snapshot: BotSnapshot) => void;
  reject: (error: Error) => void;
}

interface SnapshotRequest {
  token: number;
  requestId: string;
  kind: SnapshotCommandType;
  refreshTrackedDetails: boolean;
}

interface SnapshotFetchOptions {
  force: boolean;
  refreshTrackedDetails: boolean;
  seedBatches?: readonly BotBatch[];
}

const INITIAL_STATE: BotClientState = {
  status: 'idle',
  syncing: false,
  snapshot: null,
  homeMessages: [],
  homeLoaded: false,
  homeNextCursor: undefined,
  files: [],
  filesLoaded: false,
  activityDetails: {},
  error: null,
};

function fileRefKey(ref: BotFileRef): string {
  return ref.kind === 'library'
    ? `library:${ref.artifactId}@${String(ref.version)}`
    : `workspace:${ref.outputId}`;
}

function toFailureOutcome(reply: BotResultFailureReply): BotCommandFailure {
  const outcome: BotCommandFailure = {
    ok: false,
    code: reply.code,
    message: reply.message,
  };
  if (reply.current !== undefined) outcome.current = reply.current;
  return outcome;
}

function sortActivityRows(rows: readonly BotActivityRow[]): BotActivityRow[] {
  return [...rows].sort((left, right) => right.changedAt - left.changedAt);
}

function upsertActivityRow(rows: readonly BotActivityRow[], row: BotActivityRow): BotActivityRow[] {
  const next = rows.filter((entry) => entry.commitmentId !== row.commitmentId);
  next.push(row);
  return sortActivityRows(next);
}

function applyChangedFields(snapshot: BotSnapshot, changes: BotChangedFields): BotSnapshot {
  const next: BotSnapshot = { ...snapshot };
  if (changes.paused !== undefined) next.paused = changes.paused;
  if (changes.profile !== undefined) next.profile = changes.profile;
  if (changes.instructions !== undefined) next.instructions = changes.instructions;
  if (changes.home !== undefined) next.home = changes.home;
  if (changes.delegation !== undefined) next.delegation = changes.delegation;
  if (changes.rules !== undefined) next.rules = changes.rules;
  if (changes.quota !== undefined) next.quota = changes.quota;
  if (changes.customize !== undefined) next.customize = changes.customize;
  return next;
}

function applyDecisionToList(
  decisions: readonly BotDecisionView[],
  decision: BotDecisionView,
  keepTerminal: boolean,
): BotDecisionView[] {
  const index = decisions.findIndex((entry) => entry.id === decision.id);
  if (!keepTerminal && !ACTIVE_DECISION_STATES.has(decision.state)) {
    if (index === -1) return [...decisions];
    return [...decisions.slice(0, index), ...decisions.slice(index + 1)];
  }
  if (index === -1) return [...decisions, decision];
  return [...decisions.slice(0, index), decision, ...decisions.slice(index + 1)];
}

function upsertHomeMessage(
  messages: readonly BotHomeMessage[],
  message: BotHomeMessage,
): BotHomeMessage[] {
  const index = messages.findIndex((entry) => entry.id === message.id);
  if (index === -1) return [...messages, message];
  return [...messages.slice(0, index), message, ...messages.slice(index + 1)];
}

function mergeRowOntoDetail(detail: BotActivityDetail, row: BotActivityRow): BotActivityDetail {
  const next: BotActivityDetail = {
    ...detail,
    revision: row.revision,
    title: row.title,
    sourceMessageId: row.sourceMessageId,
    status: row.status,
    preview: row.preview,
    criteria: row.criteria,
    changedAt: row.changedAt,
    actions: row.actions,
    outputs: row.outputs,
  };
  if (row.blocker !== undefined) next.blocker = row.blocker;
  else delete next.blocker;
  return next;
}

function omitActivityDetail(
  details: Readonly<Record<string, BotActivityDetail>>,
  commitmentId: string,
): Record<string, BotActivityDetail> {
  if (!Object.hasOwn(details, commitmentId)) return { ...details };
  return Object.fromEntries(Object.entries(details).filter(([id]) => id !== commitmentId));
}

function pruneActivityDetails(
  details: Readonly<Record<string, BotActivityDetail>>,
  activity: readonly BotActivityRow[],
): Record<string, BotActivityDetail> {
  const rowsById = new Map(activity.map((row) => [row.commitmentId, row]));
  const next: Record<string, BotActivityDetail> = {};
  for (const [commitmentId, detail] of Object.entries(details)) {
    const row = rowsById.get(commitmentId);
    if (!row) continue;
    next[commitmentId] = row.revision > detail.revision ? mergeRowOntoDetail(detail, row) : detail;
  }
  return next;
}

interface BatchApplyResult {
  snapshot: BotSnapshot;
  homeMessages: readonly BotHomeMessage[];
  files: readonly BotFileRow[];
  filesLoaded: boolean;
  filesUpdated: boolean;
  activityDetails: Readonly<Record<string, BotActivityDetail>>;
  homeMessagesReceived: BotHomeMessage[];
}

interface BatchApplyBase {
  readonly homeMessages: readonly BotHomeMessage[];
  readonly files: readonly BotFileRow[];
  readonly filesLoaded: boolean;
  readonly activityDetails: Readonly<Record<string, BotActivityDetail>>;
}

function applyBatchToState(
  base: BatchApplyBase,
  baseSnapshot: BotSnapshot,
  batch: BotBatch,
): BatchApplyResult {
  let snapshot: BotSnapshot = { ...baseSnapshot, seq: batch.seq };
  let homeMessages = base.homeMessages;
  let files = base.files;
  let filesLoaded = base.filesLoaded;
  let filesUpdated = false;
  const detailMap = new Map(Object.entries(base.activityDetails));
  let detailsChanged = false;
  const homeMessagesReceived: BotHomeMessage[] = [];

  for (const event of batch.events) {
    switch (event.kind) {
      case 'changed':
        snapshot = applyChangedFields(snapshot, event.changes);
        break;
      case 'activityChanged': {
        snapshot.activity = upsertActivityRow(snapshot.activity, event.row);
        const detail = detailMap.get(event.row.commitmentId);
        if (detail) {
          detailMap.set(event.row.commitmentId, mergeRowOntoDetail(detail, event.row));
          detailsChanged = true;
        }
        break;
      }
      case 'activityRemoved':
        snapshot.activity = snapshot.activity.filter(
          (row) => row.commitmentId !== event.commitmentId,
        );
        if (detailMap.delete(event.commitmentId)) detailsChanged = true;
        break;
      case 'homeMessage':
        homeMessages = upsertHomeMessage(homeMessages, event.message);
        homeMessagesReceived.push(event.message);
        break;
      case 'decisionChanged': {
        snapshot.decisions = applyDecisionToList(snapshot.decisions, event.decision, false);
        const detail = detailMap.get(event.decision.commitmentId);
        if (detail) {
          detailMap.set(event.decision.commitmentId, {
            ...detail,
            decisions: applyDecisionToList(detail.decisions, event.decision, true),
          });
          detailsChanged = true;
        }
        break;
      }
      case 'filesChanged':
        files = event.rows;
        filesLoaded = true;
        filesUpdated = true;
        break;
    }
  }

  return {
    snapshot,
    homeMessages,
    files,
    filesLoaded,
    filesUpdated,
    activityDetails: detailsChanged ? Object.fromEntries(detailMap) : base.activityDetails,
    homeMessagesReceived,
  };
}

function isBotReplyType(type: string): type is BotReply['type'] {
  return type in botReplyTable;
}

function formatZodIssue(error: {
  issues: { path: (string | number)[]; message: string }[];
}): string {
  const first = error.issues.at(0);
  if (!first) return 'Invalid Bot wire payload.';
  const path = first.path.length > 0 ? `${first.path.join('.')}: ` : '';
  return `${path}${first.message}`;
}

export class BotClient {
  private readonly requestTimeoutMs: number;
  private readonly onValidationError: ((message: string, raw: unknown) => void) | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly pending = new Map<string, PendingRequest>();
  private readonly trackedDetails = new Map<string, number>();
  private readonly detailReadSeq = new Map<string, number>();
  private readonly detailFetchOrder = new Map<string, number>();
  private readonly unsubscribers: (() => void)[] = [];

  private state: BotClientState = INITIAL_STATE;
  private disposed = false;
  private hasOpened = false;
  private sawDisconnect = false;
  private snapshotToken = 0;
  private snapshotInFlight: SnapshotRequest | null = null;
  private snapshotWaiters: SnapshotWaiter[] = [];
  private bufferedBatches: BotBatch[] = [];
  private invalidBatchDuringSync = false;
  private stalledGapRefetches = 0;
  private filesSeq = -1;
  private filesFetchOrder = 0;
  private latestHomeReadOrder = 0;
  private liveHomeDuringRead = new Map<number, BotHomeMessage[]>();

  constructor(
    private readonly transport: BotTransport,
    options: BotClientOptions = {},
  ) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.onValidationError = options.onValidationError;
    this.unsubscribers.push(
      this.transport.subscribe((event) => {
        this.handleServerEvent(event);
      }),
    );
    if (this.transport.onReconnected) {
      this.unsubscribers.push(
        this.transport.onReconnected(() => {
          this.handleReconnect();
        }),
      );
    }
    if (this.transport.subscribeRuntimeReplaced) {
      this.unsubscribers.push(
        this.transport.subscribeRuntimeReplaced((_live, resentRequestIds) => {
          this.handleRuntimeReplaced(resentRequestIds);
        }),
      );
    }
  }

  getState(): BotClientState {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Marks an Activity detail as open so it is automatically refreshed on seq
   * gap recovery and sidecar reconnect. Returns a release function.
   */
  trackActivityDetail(commitmentId: string): () => void {
    const count = this.trackedDetails.get(commitmentId) ?? 0;
    this.trackedDetails.set(commitmentId, count + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const current = this.trackedDetails.get(commitmentId) ?? 0;
      if (current <= 1) this.trackedDetails.delete(commitmentId);
      else this.trackedDetails.set(commitmentId, current - 1);
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.unsubscribers.length = 0;
    const error = new BotClientError('disposed', 'Bot client was disposed.');
    for (const waiter of this.pending.values()) {
      globalThis.clearTimeout(waiter.timeout);
      waiter.reject(error);
    }
    this.pending.clear();
    this.snapshotInFlight = null;
    this.settleSnapshotWaiters({ ok: false, error });
    this.bufferedBatches = [];
    this.liveHomeDuringRead.clear();
    this.trackedDetails.clear();
    this.listeners.clear();
  }

  open(): Promise<BotSnapshot> {
    this.assertNotDisposed();
    this.hasOpened = true;
    return this.fetchSnapshot('bot.open', { force: false, refreshTrackedDetails: false });
  }

  refresh(options?: { force?: boolean }): Promise<BotSnapshot> {
    this.assertNotDisposed();
    const kind: SnapshotCommandType =
      this.state.snapshot === null && this.hasOpened ? 'bot.open' : 'bot.snapshot';
    return this.fetchSnapshot(kind, {
      force: options?.force ?? true,
      refreshTrackedDetails: true,
    });
  }

  async readHome(options?: { before?: string }): Promise<BotCommandOutcome<BotHomePage>> {
    const commandInput: CommandInput<'bot.home.read'> = {};
    if (options?.before !== undefined) commandInput.before = options.before;
    const isLatestPage = options?.before === undefined;
    const readOrder = isLatestPage ? ++this.latestHomeReadOrder : 0;
    if (isLatestPage) this.liveHomeDuringRead.set(readOrder, []);

    try {
      const reply = await this.sendCommand('bot.home.read', commandInput, 'bot.home.page');
      if (reply.type === 'bot.result') return toFailureOutcome(reply);
      const page: BotHomePage = { messages: reply.messages };
      if (reply.nextCursor !== undefined) page.nextCursor = reply.nextCursor;

      if (isLatestPage) {
        if (readOrder === this.latestHomeReadOrder) {
          let merged: readonly BotHomeMessage[] = reply.messages;
          const liveDuring = this.liveHomeDuringRead.get(readOrder) ?? [];
          for (const msg of liveDuring) merged = upsertHomeMessage(merged, msg);
          this.publish({
            ...this.state,
            homeMessages: merged,
            homeLoaded: true,
            homeNextCursor: reply.nextCursor,
          });
        }
      } else {
        const existingIds = new Set(this.state.homeMessages.map((msg) => msg.id));
        const older = reply.messages.filter((msg) => !existingIds.has(msg.id));
        this.publish({
          ...this.state,
          homeMessages: [...older, ...this.state.homeMessages],
          homeLoaded: true,
          homeNextCursor: reply.nextCursor,
        });
      }

      return { ok: true, ...page };
    } finally {
      if (isLatestPage) this.liveHomeDuringRead.delete(readOrder);
    }
  }

  async sendHomeMessage(text: string): Promise<BotCommandOutcome<{ messageId: string }>> {
    const reply = await this.sendCommand('bot.home.send', { text }, 'bot.home.queued');
    if (reply.type === 'bot.result') return toFailureOutcome(reply);
    return { ok: true, messageId: reply.messageId };
  }

  stopHome(): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.home.stop', {});
  }

  async updateHomeSettings(
    input: CommandInput<'bot.home.updateSettings'>,
  ): Promise<BotCommandOutcome<BotHomeSettingsReceipt>> {
    const reply = await this.sendCommand('bot.home.updateSettings', input, 'bot.home.settings');
    if (reply.type === 'bot.result') return toFailureOutcome(reply);
    const receipt: BotHomeSettingsReceipt = {
      requestId: reply.requestId,
      fields: reply.fields,
    };
    if (reply.confirmed !== undefined) receipt.confirmed = reply.confirmed;
    return { ok: true, ...receipt };
  }

  async listActivity(options?: {
    status?: BotCommitmentStatus[];
  }): Promise<BotCommandOutcome<{ seq: number; rows: BotActivityRow[] }>> {
    const commandInput: CommandInput<'bot.activity.list'> = {};
    if (options?.status !== undefined) commandInput.status = options.status;
    const reply = await this.sendCommand('bot.activity.list', commandInput, 'bot.activity.rows');
    if (reply.type === 'bot.result') return toFailureOutcome(reply);
    return { ok: true, seq: reply.seq, rows: reply.rows };
  }

  async readActivity(
    commitmentId: string,
  ): Promise<BotCommandOutcome<{ seq: number; detail: BotActivityDetail }>> {
    const fetchOrder = (this.detailFetchOrder.get(commitmentId) ?? 0) + 1;
    this.detailFetchOrder.set(commitmentId, fetchOrder);
    const reply = await this.sendCommand(
      'bot.activity.read',
      { commitmentId },
      'bot.activity.detail',
    );
    if (reply.type === 'bot.result') {
      if (reply.code === 'not-found' && Object.hasOwn(this.state.activityDetails, commitmentId)) {
        this.publish({
          ...this.state,
          activityDetails: omitActivityDetail(this.state.activityDetails, commitmentId),
        });
      }
      return toFailureOutcome(reply);
    }

    const latestOrder = this.detailFetchOrder.get(commitmentId) ?? 0;
    const previousSeq = this.detailReadSeq.get(commitmentId) ?? -1;
    if (fetchOrder === latestOrder && reply.seq >= previousSeq) {
      const snapshotRow = this.state.snapshot?.activity.find(
        (row) => row.commitmentId === commitmentId,
      );
      const removedAfterReply =
        this.state.snapshot !== null && reply.seq < this.state.snapshot.seq && !snapshotRow;
      if (!removedAfterReply) {
        this.detailReadSeq.set(commitmentId, reply.seq);
        const detail =
          snapshotRow && snapshotRow.revision > reply.detail.revision
            ? mergeRowOntoDetail(reply.detail, snapshotRow)
            : reply.detail;
        this.publish({
          ...this.state,
          activityDetails: { ...this.state.activityDetails, [commitmentId]: detail },
        });
      }
    }

    return { ok: true, seq: reply.seq, detail: reply.detail };
  }

  async listFiles(): Promise<BotCommandOutcome<{ seq: number; rows: BotFileRow[] }>> {
    const fetchOrder = ++this.filesFetchOrder;
    const reply = await this.sendCommand('bot.files.list', {}, 'bot.files.rows');
    if (reply.type === 'bot.result') return toFailureOutcome(reply);

    if (fetchOrder === this.filesFetchOrder && reply.seq >= this.filesSeq) {
      this.filesSeq = reply.seq;
      this.publish({
        ...this.state,
        files: reply.rows,
        filesLoaded: true,
      });
    }

    return { ok: true, seq: reply.seq, rows: reply.rows };
  }

  async openFile(ref: BotFileRef): Promise<BotCommandOutcome<BotFileOpenResult>> {
    const reply = await this.sendCommand('bot.files.open', { ref }, 'bot.files.opened');
    if (reply.type === 'bot.result') return toFailureOutcome(reply);
    if (fileRefKey(reply.ref) !== fileRefKey(ref)) {
      throw new BotClientError(
        'invalid-response',
        'bot.files.opened reply targeted a different file reference.',
      );
    }
    this.syncFileAvailability(reply.ref, reply.availability);

    if (reply.availability === 'available') {
      const result: Extract<BotFileOpenResult, { availability: 'available' }> = {
        availability: 'available',
        ref: reply.ref,
      };
      if (reply.path !== undefined) result.path = reply.path;
      if (reply.changedSince !== undefined) result.changedSince = reply.changedSince;
      return { ok: true, ...result };
    }
    return { ok: true, availability: reply.availability, ref: reply.ref };
  }

  updateProfile(
    input: CommandInput<'bot.profile.update'>,
  ): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.profile.update', input);
  }

  updateInstructions(
    input: CommandInput<'bot.instructions.update'>,
  ): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.instructions.update', input);
  }

  updateDelegation(
    input: CommandInput<'bot.delegation.update'>,
  ): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.delegation.update', input);
  }

  updateRules(
    input: CommandInput<'bot.rules.update'>,
  ): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.rules.update', input);
  }

  pause(): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.pause', {});
  }

  resume(): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.resume', {});
  }

  cancelCommitment(
    input: CommandInput<'bot.commitment.cancel'>,
  ): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.commitment.cancel', input);
  }

  pauseCommitment(
    input: CommandInput<'bot.commitment.pause'>,
  ): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.commitment.pause', input);
  }

  resumeCommitment(
    input: CommandInput<'bot.commitment.resume'>,
  ): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.commitment.resume', input);
  }

  steerCommitment(
    input: CommandInput<'bot.commitment.steer'>,
  ): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.commitment.steer', input);
  }

  stopChat(input: CommandInput<'bot.chat.stop'>): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.chat.stop', input);
  }

  async settleDecision(input: {
    decisionId: string;
    revision: number;
    choice: BotDecisionChoice;
  }): Promise<BotCommandOutcome<{ seq: number; decision: BotDecisionView }>> {
    const reply = await this.sendCommand('bot.decision.settle', input, 'bot.decision.settled');
    if (reply.type === 'bot.result') return toFailureOutcome(reply);
    return { ok: true, seq: reply.seq, decision: reply.decision };
  }

  private assertNotDisposed(): void {
    if (this.disposed) throw new BotClientError('disposed', 'Bot client was disposed.');
  }

  private publish(next: BotClientState): void {
    if (this.disposed) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  private syncFileAvailability(ref: BotFileRef, availability: BotFileRow['availability']): void {
    if (!this.state.filesLoaded) return;
    const key = fileRefKey(ref);
    const index = this.state.files.findIndex((row) => fileRefKey(row.ref) === key);
    const existing = index >= 0 ? this.state.files[index] : undefined;
    if (!existing || existing.availability === availability) return;
    const updatedRow: BotFileRow = { ...existing, availability };
    this.publish({
      ...this.state,
      files: [
        ...this.state.files.slice(0, index),
        updatedRow,
        ...this.state.files.slice(index + 1),
      ],
    });
  }

  private cancelPendingRequest(requestId: string): void {
    const waiter = this.pending.get(requestId);
    if (!waiter) return;
    globalThis.clearTimeout(waiter.timeout);
    this.pending.delete(requestId);
  }

  private settleSnapshotWaiters(
    outcome: { ok: true; snapshot: BotSnapshot } | { ok: false; error: Error },
  ): void {
    const waiters = this.snapshotWaiters;
    this.snapshotWaiters = [];
    for (const waiter of waiters) {
      if (outcome.ok) waiter.resolve(outcome.snapshot);
      else waiter.reject(outcome.error);
    }
  }

  private fetchSnapshot(
    kind: SnapshotCommandType,
    options: SnapshotFetchOptions,
  ): Promise<BotSnapshot> {
    if (!options.force && this.snapshotInFlight) {
      if (options.seedBatches) this.bufferedBatches.push(...options.seedBatches);
      if (options.refreshTrackedDetails) this.snapshotInFlight.refreshTrackedDetails = true;
      return new Promise<BotSnapshot>((resolve, reject) => {
        this.snapshotWaiters.push({ resolve, reject });
      });
    }

    const previousInFlight = this.snapshotInFlight;
    const refreshTrackedDetails =
      options.refreshTrackedDetails || (previousInFlight?.refreshTrackedDetails ?? false);
    if (previousInFlight) this.cancelPendingRequest(previousInFlight.requestId);

    const token = ++this.snapshotToken;
    const requestId = `bot-${crypto.randomUUID()}`;
    const command: BotCommand = { type: kind, requestId };
    this.bufferedBatches = options.seedBatches ? [...options.seedBatches] : [];
    this.invalidBatchDuringSync = false;
    this.snapshotInFlight = { token, requestId, kind, refreshTrackedDetails };

    const callerPromise = new Promise<BotSnapshot>((resolve, reject) => {
      this.snapshotWaiters.push({ resolve, reject });
    });

    this.publish({
      ...this.state,
      status: this.state.snapshot ? this.state.status : 'loading',
      syncing: true,
      error: null,
    });

    void this.dispatchRawCommand(command, 'bot.snapshot', true)
      .then((reply) => {
        if (reply.type === 'bot.result') {
          throw new BotClientError('command-failed', reply.message);
        }
        this.commitSnapshot(token, reply.snapshot);
      })
      .catch((cause: unknown) => {
        if (this.snapshotToken !== token || this.disposed) return;
        this.snapshotInFlight = null;
        this.bufferedBatches = [];
        this.invalidBatchDuringSync = false;
        this.stalledGapRefetches = 0;
        const error =
          cause instanceof Error
            ? cause
            : new BotClientError('command-failed', 'Could not load Bot state from DROIDEX.');
        this.publish({
          ...this.state,
          status: this.state.snapshot ? 'ready' : 'error',
          syncing: false,
          error: error.message,
        });
        this.settleSnapshotWaiters({ ok: false, error });
      });

    return callerPromise;
  }

  private commitSnapshot(token: number, received: BotSnapshot): void {
    if (this.disposed || token !== this.snapshotToken) return;

    const previousSeq = this.state.snapshot?.seq ?? -1;
    const refreshTrackedDetails = this.snapshotInFlight?.refreshTrackedDetails ?? false;
    const buffered = this.bufferedBatches;
    const sawInvalidBatch = this.invalidBatchDuringSync;
    this.snapshotInFlight = null;
    this.bufferedBatches = [];
    this.invalidBatchDuringSync = false;

    const baseSnapshot: BotSnapshot = {
      ...received,
      activity: sortActivityRows(received.activity),
    };
    const baseState: BotClientState = {
      ...this.state,
      status: 'ready',
      syncing: false,
      snapshot: baseSnapshot,
      activityDetails: pruneActivityDetails(this.state.activityDetails, baseSnapshot.activity),
      error: null,
    };

    const drained = this.drainBufferedBatches(baseState, baseSnapshot, buffered);
    const needsResync = sawInvalidBatch || drained.remainingBatches.length > 0;
    if (needsResync) {
      this.finishStalledOrResyncSnapshot(
        drained.state,
        drained.snapshot,
        previousSeq,
        drained.remainingBatches,
      );
      return;
    }

    this.stalledGapRefetches = 0;
    this.publish(drained.state);
    this.settleSnapshotWaiters({ ok: true, snapshot: drained.snapshot });
    if (refreshTrackedDetails) this.refreshTrackedActivityDetails();
  }

  private drainBufferedBatches(
    initialState: BotClientState,
    initialSnapshot: BotSnapshot,
    buffered: readonly BotBatch[],
  ): { state: BotClientState; snapshot: BotSnapshot; remainingBatches: BotBatch[] } {
    let snapshot = initialSnapshot;
    let homeMessages = initialState.homeMessages;
    let files = initialState.files;
    let filesLoaded = initialState.filesLoaded;
    let activityDetails = initialState.activityDetails;
    let remainingBatches: BotBatch[] = [];

    for (const [index, batch] of buffered.entries()) {
      if (batch.botId !== snapshot.botId) {
        remainingBatches = buffered.slice(index);
        break;
      }
      if (batch.seq <= snapshot.seq) continue;
      if (batch.seq !== snapshot.seq + 1) {
        remainingBatches = buffered.slice(index);
        break;
      }
      const applied = applyBatchToState(
        { homeMessages, files, filesLoaded, activityDetails },
        snapshot,
        batch,
      );
      snapshot = applied.snapshot;
      homeMessages = applied.homeMessages;
      files = applied.files;
      filesLoaded = applied.filesLoaded;
      activityDetails = applied.activityDetails;
      if (applied.filesUpdated) this.filesSeq = Math.max(this.filesSeq, batch.seq);
      this.recordLiveHomeMessages(applied.homeMessagesReceived);
    }

    const state: BotClientState = {
      ...initialState,
      snapshot,
      homeMessages,
      files,
      filesLoaded,
      activityDetails,
    };
    return { state, snapshot, remainingBatches };
  }

  private finishStalledOrResyncSnapshot(
    state: BotClientState,
    snapshot: BotSnapshot,
    previousSeq: number,
    remainingBatches: readonly BotBatch[],
  ): void {
    const progressed = snapshot.seq > previousSeq;
    this.stalledGapRefetches = progressed ? 0 : this.stalledGapRefetches + 1;
    if (this.stalledGapRefetches > MAX_STALLED_GAP_REFETCHES) {
      this.stalledGapRefetches = 0;
      this.publish({
        ...state,
        error: 'Bot event stream sequence gap could not be resolved.',
      });
      this.settleSnapshotWaiters({ ok: true, snapshot });
      return;
    }
    this.publish(state);
    const refetchOptions: SnapshotFetchOptions = {
      force: true,
      refreshTrackedDetails: true,
    };
    if (remainingBatches.length > 0) refetchOptions.seedBatches = remainingBatches;
    void this.fetchSnapshot('bot.snapshot', refetchOptions).catch(() => undefined);
  }

  private refreshTrackedActivityDetails(): void {
    const activeIds = new Set(this.state.snapshot?.activity.map((row) => row.commitmentId) ?? []);
    for (const commitmentId of this.trackedDetails.keys()) {
      if (!activeIds.has(commitmentId)) continue;
      void this.readActivity(commitmentId).catch(() => undefined);
    }
  }

  private recordLiveHomeMessages(messages: readonly BotHomeMessage[]): void {
    if (messages.length === 0 || this.liveHomeDuringRead.size === 0) return;
    for (const bucket of this.liveHomeDuringRead.values()) bucket.push(...messages);
  }

  private triggerResync(seedBatches?: readonly BotBatch[]): void {
    if (this.disposed) return;
    if (this.state.snapshot === null && !this.hasOpened && this.snapshotInFlight === null) return;
    const kind: SnapshotCommandType =
      this.state.snapshot === null && this.hasOpened ? 'bot.open' : 'bot.snapshot';
    const options: SnapshotFetchOptions = {
      force: true,
      refreshTrackedDetails: true,
    };
    if (seedBatches && seedBatches.length > 0) options.seedBatches = seedBatches;
    void this.fetchSnapshot(kind, options).catch(() => undefined);
  }

  private handleReconnect(): void {
    if (this.disposed) return;
    this.sawDisconnect = false;
    // Direct replies travel only on the socket that sent the command; any
    // non-snapshot request still pending came from the previous socket.
    const snapshotRequestId = this.snapshotInFlight?.requestId;
    const error = new BotClientError(
      'disconnected',
      'Connection was lost before DROIDEX answered.',
    );
    for (const [requestId, waiter] of this.pending.entries()) {
      if (requestId === snapshotRequestId) continue;
      globalThis.clearTimeout(waiter.timeout);
      this.pending.delete(requestId);
      waiter.reject(error);
    }
    this.triggerResync();
  }

  private handleRuntimeReplaced(resentRequestIds: ReadonlySet<string>): void {
    if (this.disposed) return;
    const error = new BotClientError(
      'runtime-replaced',
      'The DROIDEX runtime restarted before answering.',
    );
    for (const [requestId, waiter] of this.pending.entries()) {
      if (resentRequestIds.has(requestId)) continue;
      globalThis.clearTimeout(waiter.timeout);
      this.pending.delete(requestId);
      waiter.reject(error);
    }

    if (this.snapshotInFlight && resentRequestIds.has(this.snapshotInFlight.requestId)) {
      return;
    }
    this.snapshotInFlight = null;
    this.triggerResync();
  }

  private handleServerEvent(rawEvent: ServerEvent): void {
    if (this.disposed) return;
    const raw: unknown = rawEvent;
    if (!isRecord(raw) || typeof raw.type !== 'string') return;
    const type = raw.type;

    if (type === 'connection') {
      this.handleConnectionEvent(rawEvent);
      return;
    }
    if (type === 'error') {
      this.handleBridgeErrorEvent(rawEvent);
      return;
    }
    if (type === 'bot.batch') {
      this.handleBotBatch(raw);
      return;
    }
    if (isBotReplyType(type)) {
      this.handleBotReply(type, raw);
    }
  }

  private handleConnectionEvent(event: ServerEvent): void {
    if (event.type !== 'connection') return;
    if (event.status === 'error') {
      this.sawDisconnect = true;
      return;
    }
    const shouldRefetch =
      (this.state.snapshot !== null || this.sawDisconnect) && this.snapshotInFlight === null;
    this.sawDisconnect = false;
    if (shouldRefetch) this.triggerResync();
  }

  private handleBridgeErrorEvent(event: ServerEvent): void {
    if (event.type !== 'error') return;
    if (event.code === 'bridge.resync_required') {
      this.triggerResync();
      return;
    }
    if (!event.requestId) return;
    const waiter = this.pending.get(event.requestId);
    if (!waiter) return;
    globalThis.clearTimeout(waiter.timeout);
    this.pending.delete(event.requestId);
    const code: BotClientErrorCode =
      event.code === 'bridge.unsupported_command' ? 'unsupported-command' : 'command-failed';
    waiter.reject(new BotClientError(code, event.message));
  }

  private handleBotBatch(raw: unknown): void {
    const parsed = botServerEventTable['bot.batch'].safeParse(raw);
    if (!parsed.success) {
      const reason = `Invalid bot.batch payload: ${formatZodIssue(parsed.error)}`;
      this.onValidationError?.(reason, raw);
      if (this.snapshotInFlight) {
        this.invalidBatchDuringSync = true;
      } else if (this.state.snapshot !== null) {
        this.triggerResync();
      }
      return;
    }

    const batch = parsed.data;
    if (this.snapshotInFlight) {
      this.bufferedBatches.push(batch);
      return;
    }

    const current = this.state.snapshot;
    if (!current) return;
    if (batch.botId !== current.botId) {
      this.triggerResync([batch]);
      return;
    }
    if (batch.seq <= current.seq) return;
    if (batch.seq !== current.seq + 1) {
      this.triggerResync([batch]);
      return;
    }

    const applied = applyBatchToState(this.state, current, batch);
    if (applied.filesUpdated) this.filesSeq = Math.max(this.filesSeq, batch.seq);
    this.recordLiveHomeMessages(applied.homeMessagesReceived);
    this.publish({
      ...this.state,
      snapshot: applied.snapshot,
      homeMessages: applied.homeMessages,
      files: applied.files,
      filesLoaded: applied.filesLoaded,
      activityDetails: applied.activityDetails,
    });
  }

  private handleBotReply(type: BotReply['type'], raw: unknown): void {
    const requestId = isRecord(raw) && typeof raw.requestId === 'string' ? raw.requestId : null;
    const waiter = requestId ? this.pending.get(requestId) : undefined;

    const parsed = botReplyTable[type].safeParse(raw);
    if (!parsed.success) {
      const reason = `Invalid ${type} reply: ${formatZodIssue(parsed.error)}`;
      this.onValidationError?.(reason, raw);
      if (waiter && requestId) {
        globalThis.clearTimeout(waiter.timeout);
        this.pending.delete(requestId);
        waiter.reject(new BotClientError('invalid-response', reason));
      }
      return;
    }

    if (!waiter || !requestId) return;
    const reply: BotReply = parsed.data;
    globalThis.clearTimeout(waiter.timeout);
    this.pending.delete(requestId);

    if (reply.type === waiter.expectedReply || (reply.type === 'bot.result' && !reply.ok)) {
      waiter.resolve(reply);
      return;
    }
    waiter.reject(
      new BotClientError(
        'invalid-response',
        `Expected ${waiter.expectedReply} reply but received ${reply.type}.`,
      ),
    );
  }

  private async sendResultCommand<Type extends BotCommand['type']>(
    type: Type,
    input: CommandInput<Type>,
  ): Promise<BotCommandOutcome<{ seq: number }>> {
    const reply = await this.sendCommand(type, input, 'bot.result');
    if (!reply.ok) return toFailureOutcome(reply);
    return { ok: true, seq: reply.seq };
  }

  private sendCommand<Type extends BotCommand['type'], Expected extends BotReply['type']>(
    type: Type,
    input: CommandInput<Type>,
    expectedReply: Expected,
  ): Promise<Extract<BotReply, { type: Expected }> | BotResultFailureReply> {
    this.assertNotDisposed();
    const requestId = `bot-${crypto.randomUUID()}`;
    const candidate = { ...input, type, requestId };
    const validated = botCommandSchema.safeParse(candidate);
    if (!validated.success) {
      return Promise.reject(
        new BotClientError(
          'invalid-command',
          `Invalid ${type} command: ${formatZodIssue(validated.error)}`,
        ),
      );
    }
    return this.dispatchRawCommand(validated.data, expectedReply, false);
  }

  private dispatchRawCommand<Expected extends BotReply['type']>(
    command: BotCommand,
    expectedReply: Expected,
    allowOfflineQueue: boolean,
  ): Promise<Extract<BotReply, { type: Expected }> | BotResultFailureReply> {
    this.assertNotDisposed();
    return new Promise((resolve, reject) => {
      const timeout = globalThis.setTimeout(() => {
        this.pending.delete(command.requestId);
        reject(
          new BotClientError(
            'timeout',
            `DROIDEX did not answer ${command.type} within ${String(this.requestTimeoutMs)}ms.`,
          ),
        );
      }, this.requestTimeoutMs);

      this.pending.set(command.requestId, {
        expectedReply,
        resolve: (reply) => {
          resolve(reply as Extract<BotReply, { type: Expected }> | BotResultFailureReply);
        },
        reject,
        timeout,
      });

      const sent =
        allowOfflineQueue || !this.transport.sendIfConnected
          ? this.transport.send(command)
          : this.transport.sendIfConnected(command);

      if (!sent) {
        globalThis.clearTimeout(timeout);
        this.pending.delete(command.requestId);
        reject(new BotClientError('disconnected', 'DROIDEX is not connected.'));
      }
    });
  }
}

let defaultBotClient: BotClient | null = null;

export function getBotClient(): BotClient {
  defaultBotClient ??= new BotClient(bridge);
  return defaultBotClient;
}
