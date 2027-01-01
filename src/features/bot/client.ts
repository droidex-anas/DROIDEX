import type {
  BotActivityDetail,
  BotActivityRow,
  BotCommand,
  BotDecisionChoice,
  BotDecisionView,
  BotEvent,
  BotFileRef,
  BotFileRow,
  BotHomeMessage,
  BotHomeSettings,
  BotReply,
  BotServerEvent,
  BotSnapshot,
  ClientCommand,
  ServerEvent,
  TranscriptEvent,
} from '@droidex/protocol';
import { botCommandSchema, botReplyTable } from '@droidex/protocol/wire';
import { withoutKey } from '../../lib/records';
import {
  UNREAD_CHAT,
  appendRow,
  applyChildTurn,
  prependChatPage,
  rowsAfter,
  turnUnderWay,
  type BotChat,
  type BotChatPage,
} from './chats';

/** Opening Bot can wait for every sign-in check, and a new Alt model for Droid to start. */
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_STALLED_GAP_REFETCHES = 2;
/** The newest messages that stay loaded when nobody reads the ones before them. */
const HOME_AT_REST = 50;

type BotBatch = Extract<BotServerEvent, { type: 'bot.batch' }>;
type BotResultFailureReply = Extract<BotReply, { type: 'bot.result'; ok: false }>;
type BotChatLive = Extract<BotServerEvent, { type: 'bot.chat.live' }>;
type BotChatSettingsReply = Extract<BotReply, { type: 'bot.chat.settings' }>;
type BotHomeSettingsReply = Extract<BotReply, { type: 'bot.home.settings' }>;
type BotChangedFields = Extract<BotEvent, { kind: 'changed' }>['changes'];
type BridgeErrorEvent = Extract<ServerEvent, { type: 'error' }>;
type CommandInput<Type extends BotCommand['type']> = Omit<
  Extract<BotCommand, { type: Type }>,
  'type' | 'requestId'
>;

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

const BRIDGE_ERROR_CODES: Partial<Record<string, BotClientErrorCode>> = {
  'bridge.unsupported_command': 'unsupported-command',
  'bridge.invalid_reply': 'invalid-response',
};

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

export interface BotChatSettingsReceipt {
  fields: BotChatSettingsReply['fields'];
  settingsRevision: number;
}

export type BotFileOpenResult =
  | {
      availability: 'available';
      ref: BotFileRef;
      path?: string;
      /** The workspace folder the file is in. */
      root?: string;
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
  /** What you sent whose saved copy `homeMessages` does not hold yet. */
  homeSending: readonly BotHomeMessage[];
  homeLoaded: boolean;
  homeNextCursor: string | undefined;
  /** What Home does and says in the turn under way, up to the message it is still writing. */
  homeLive: TranscriptEvent[];
  /** The chats that are open in a view. */
  chats: Readonly<Record<string, BotChat>>;
  files: readonly BotFileRow[];
  filesLoaded: boolean;
  activityDetails: Readonly<Record<string, BotActivityDetail>>;
  error: string | null;
}

/**
 * The Bridge validates every reply and event before it reaches subscribers, so
 * a transport only ever delivers wire-checked `ServerEvent`s.
 */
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
  /** Set when events may have been missed, so loaded views refetch after commit. */
  resync: boolean;
}

interface SnapshotFetchOptions {
  current?: boolean;
  force: boolean;
  resync: boolean;
  seedBatches?: readonly BotBatch[];
}

const INITIAL_STATE: BotClientState = {
  status: 'idle',
  syncing: false,
  snapshot: null,
  homeMessages: [],
  homeSending: [],
  homeLoaded: false,
  homeNextCursor: undefined,
  homeLive: [],
  chats: {},
  files: [],
  filesLoaded: false,
  activityDetails: {},
  error: null,
};

const newRequestId = () => `bot-${crypto.randomUUID()}`;

/** A sent message goes once its saved copy, under the same id, is in the conversation. */
function withoutSaved(state: BotClientState): BotClientState {
  const { homeMessages, homeSending } = state;
  if (homeSending.length === 0) return state;
  const saved = new Set(homeMessages.map(({ id }) => id));
  // Kept as it is while nothing goes, so rows that stream in meanwhile do not rebuild the chat.
  if (!homeSending.some(({ id }) => saved.has(id))) return state;
  return { ...state, homeSending: homeSending.filter(({ id }) => !saved.has(id)) };
}

function isBotReply(event: ServerEvent): event is BotReply {
  return event.type in botReplyTable;
}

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
  if (changes.memory !== undefined) next.memory = changes.memory;
  if (changes.home !== undefined) next.home = changes.home;
  if (changes.delegation !== undefined) next.delegation = changes.delegation;
  if (changes.rules !== undefined) next.rules = changes.rules;
  if (changes.reminders !== undefined) next.reminders = changes.reminders;
  if (changes.quota !== undefined) next.quota = changes.quota;
  if (changes.customize !== undefined) next.customize = changes.customize;
  return next;
}

function upsertDecision(
  decisions: readonly BotDecisionView[],
  decision: BotDecisionView,
): BotDecisionView[] {
  const index = decisions.findIndex((entry) => entry.id === decision.id);
  if (index === -1) return [...decisions, decision];
  return [...decisions.slice(0, index), decision, ...decisions.slice(index + 1)];
}

function applyOpenDecision(
  decisions: readonly BotDecisionView[],
  decision: BotDecisionView,
): BotDecisionView[] {
  if (decision.awaitsUser) return upsertDecision(decisions, decision);
  return decisions.filter((entry) => entry.id !== decision.id);
}

/**
 * Updates a loaded message in place or adds a new one at the end. One that
 * belongs to an older page is left for that page's read, which places it.
 */
function applyHomeMessage(
  messages: readonly BotHomeMessage[],
  nextCursor: string | undefined,
  message: BotHomeMessage,
): readonly BotHomeMessage[] {
  const index = messages.findIndex((entry) => entry.id === message.id);
  if (index === -1) {
    const oldest = messages.at(0);
    const isOnOlderPage = nextCursor !== undefined && oldest && message.at <= oldest.at;
    return isOnOlderPage ? messages : [...messages, message];
  }
  return [...messages.slice(0, index), message, ...messages.slice(index + 1)];
}

/**
 * Joins the newest page onto the cached conversation, which is known to have
 * no gap up to the message `joinEdge`. When that part does not hold the page's
 * oldest message, unread ones may lie between them, so the cache is dropped
 * and paging goes on from the page's own cursor.
 */
function mergeLatestHomePage(
  state: BotClientState,
  joinEdge: string | null | undefined,
  replyMessages: readonly BotHomeMessage[],
  replyNextCursor: string | undefined,
  liveDuring: readonly BotHomeMessage[],
): { homeMessages: readonly BotHomeMessage[]; homeNextCursor: string | undefined } {
  let merged = replyMessages;
  let homeNextCursor = replyNextCursor;
  const edgeIndex = state.homeMessages.findIndex((msg) => msg.id === joinEdge);
  const cached = state.homeMessages.slice(0, edgeIndex + 1);
  const oldestId = replyMessages.at(0)?.id;
  const joins = replyNextCursor === undefined || cached.some((msg) => msg.id === oldestId);
  if (state.homeLoaded && joins) {
    const replyIds = new Set(replyMessages.map((msg) => msg.id));
    const preservedOlder = cached.filter((msg) => !replyIds.has(msg.id));
    merged = [...preservedOlder, ...replyMessages];
    if (preservedOlder.length > 0) homeNextCursor = state.homeNextCursor;
  }
  for (const msg of liveDuring) merged = applyHomeMessage(merged, homeNextCursor, msg);
  return { homeMessages: merged, homeNextCursor };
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

function reconcileDetailWithSnapshot(
  detail: BotActivityDetail,
  snapshot: BotSnapshot | null,
  detailSeq: number,
  rowUpdatedSeq: number,
): BotActivityDetail | null {
  if (!snapshot || detailSeq >= snapshot.seq) return detail;
  const row = snapshot.activity.find((entry) => entry.commitmentId === detail.commitmentId);
  if (!row) return null;
  const merged =
    row.revision > detail.revision || rowUpdatedSeq > detailSeq
      ? mergeRowOntoDetail(detail, row)
      : detail;
  return {
    ...merged,
    decisions: snapshot.decisions.filter(
      (decision) => decision.commitmentId === detail.commitmentId,
    ),
  };
}

function pruneActivityDetails(
  details: Readonly<Record<string, BotActivityDetail>>,
  snapshot: BotSnapshot,
  detailReadSeq: ReadonlyMap<string, number>,
): Record<string, BotActivityDetail> {
  const rowsById = new Map(snapshot.activity.map((row) => [row.commitmentId, row]));
  const next: Record<string, BotActivityDetail> = {};
  for (const [commitmentId, detail] of Object.entries(details)) {
    const row = rowsById.get(commitmentId);
    if (!row) continue;
    const detailSeq = detailReadSeq.get(commitmentId) ?? -1;
    const merged = row.revision > detail.revision ? mergeRowOntoDetail(detail, row) : detail;
    next[commitmentId] = {
      ...merged,
      decisions:
        detailSeq <= snapshot.seq
          ? snapshot.decisions.filter((decision) => decision.commitmentId === commitmentId)
          : detail.decisions,
    };
  }
  return next;
}

interface BatchApplyResult {
  state: BotClientState;
  snapshot: BotSnapshot;
  filesUpdated: boolean;
  activityChangedIds: string[];
  activityRemovedIds: string[];
}

function applyBatch(
  state: BotClientState,
  base: BotSnapshot,
  batch: BotBatch,
  detailReadSeq: ReadonlyMap<string, number>,
): BatchApplyResult {
  let snapshot: BotSnapshot = { ...base, seq: batch.seq };
  let { homeMessages, homeLive, files, filesLoaded } = state;
  let filesUpdated = false;
  const details = new Map(Object.entries(state.activityDetails));
  // A direct reply can overtake batches, so a detail may already be past this one.
  const olderDetail = (commitmentId: string) =>
    (detailReadSeq.get(commitmentId) ?? -1) < batch.seq ? details.get(commitmentId) : undefined;
  const activityChangedIds: string[] = [];
  const activityRemovedIds: string[] = [];

  for (const event of batch.events) {
    switch (event.kind) {
      case 'changed':
        snapshot = applyChangedFields(snapshot, event.changes);
        break;
      case 'activityChanged': {
        snapshot.activity = upsertActivityRow(snapshot.activity, event.row);
        activityChangedIds.push(event.row.commitmentId);
        const detail = olderDetail(event.row.commitmentId);
        if (detail) details.set(event.row.commitmentId, mergeRowOntoDetail(detail, event.row));
        break;
      }
      case 'activityRemoved':
        snapshot.activity = snapshot.activity.filter(
          (row) => row.commitmentId !== event.commitmentId,
        );
        activityRemovedIds.push(event.commitmentId);
        details.delete(event.commitmentId);
        break;
      case 'homeMessage':
        // A message that only changed, as by a reaction, ends nothing Home does now.
        if (!homeMessages.some(({ id }) => id === event.message.id))
          homeLive = rowsAfter(homeLive, event.message);
        homeMessages = applyHomeMessage(homeMessages, state.homeNextCursor, event.message);
        break;
      case 'decisionChanged': {
        snapshot.decisions = applyOpenDecision(snapshot.decisions, event.decision);
        const { commitmentId } = event.decision;
        const detail = commitmentId && olderDetail(commitmentId);
        if (detail) {
          details.set(detail.commitmentId, {
            ...detail,
            decisions: applyOpenDecision(detail.decisions, event.decision),
          });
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
    state: {
      ...state,
      snapshot,
      homeMessages,
      homeLive: snapshot.home.busy ? homeLive : [],
      files,
      filesLoaded,
      activityDetails: Object.fromEntries(details),
    },
    snapshot,
    filesUpdated,
    activityChangedIds,
    activityRemovedIds,
  };
}

/** Counts one more view on `key`, until the returned function is called. */
function track(views: Map<string, number>, key: string, onLast?: () => void): () => void {
  views.set(key, (views.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = views.get(key) ?? 0;
    if (count > 1) views.set(key, count - 1);
    else if (views.delete(key)) onLast?.();
  };
}

function formatZodIssue(error: {
  issues: { path: (string | number)[]; message: string }[];
}): string {
  const first = error.issues.at(0);
  if (!first) return 'Invalid Bot command.';
  const path = first.path.length > 0 ? `${first.path.join('.')}: ` : '';
  return `${path}${first.message}`;
}

export class BotClient {
  private readonly requestTimeoutMs: number;
  private readonly listeners = new Set<() => void>();
  private readonly pending = new Map<string, PendingRequest>();
  private readonly trackedDetails = new Map<string, number>();
  private readonly trackedChats = new Map<string, number>();
  private readonly detailReadSeq = new Map<string, number>();
  private readonly activityRowSeq = new Map<string, number>();
  private readonly detailFetchOrder = new Map<string, number>();
  private readonly detailInFlight = new Map<string, number>();
  private readonly detailResyncPending = new Set<string>();
  /** Details a batch changed since their last read began. */
  private readonly detailChanged = new Set<string>();
  private readonly unsubscribers: (() => void)[] = [];

  private state: BotClientState = INITIAL_STATE;
  private disposed = false;
  private hasOpened = false;
  private snapshotToken = 0;
  private syncGeneration = 0;
  private snapshotInFlight: SnapshotRequest | null = null;
  private snapshotWaiters: SnapshotWaiter[] = [];
  private bufferedBatches: BotBatch[] = [];
  private stalledGapRefetches = 0;
  private filesSeq = -1;
  private filesFetchOrder = 0;
  private filesInFlight = 0;
  private filesResyncPending = false;
  private latestHomeReadOrder = 0;
  private homeResyncPending = false;
  private readonly liveHomeDuringRead = new Map<number, BotHomeMessage[]>();
  /**
   * The newest cached message when events may first have been missed or a
   * newest-page read began, null for an empty cache. Later ones may follow a
   * gap. Unset once a newest page has joined.
   */
  private homeJoinEdge: string | null | undefined;
  private olderHomeReadOrder = 0;
  private readonly olderHomeLatestOrder = new Map<string, number>();
  private readonly olderHomeInFlight = new Map<number, string>();
  private olderHomeResyncPending: string | null = null;

  constructor(
    private readonly transport: BotTransport,
    options: BotClientOptions = {},
  ) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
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
   * Marks an Activity detail as open, so it is read again when its commitment
   * changes, on seq gap recovery and on sidecar reconnect. Returns a release
   * function.
   */
  trackActivityDetail(commitmentId: string): () => void {
    return track(this.trackedDetails, commitmentId);
  }

  /**
   * Marks a chat as open, so its rows are kept, grow as it works, and are read
   * again when some may have been missed. Returns a release function.
   */
  trackChat(chat: string): () => void {
    return track(this.trackedChats, chat, () => {
      this.publish({ ...this.state, chats: withoutKey(this.state.chats, chat) });
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.unsubscribers.length = 0;
    const error = new BotClientError('disposed', 'Bot client was disposed.');
    for (const requestId of [...this.pending.keys()]) this.rejectPending(requestId, error);
    this.snapshotInFlight = null;
    this.settleSnapshotWaiters({ ok: false, error });
    this.bufferedBatches = [];
    this.liveHomeDuringRead.clear();
    this.olderHomeLatestOrder.clear();
    this.olderHomeInFlight.clear();
    this.olderHomeResyncPending = null;
    this.homeResyncPending = false;
    this.filesResyncPending = false;
    this.activityRowSeq.clear();
    this.detailInFlight.clear();
    this.detailResyncPending.clear();
    this.detailChanged.clear();
    this.trackedDetails.clear();
    this.trackedChats.clear();
    this.listeners.clear();
  }

  open(): Promise<BotSnapshot> {
    this.assertNotDisposed();
    this.hasOpened = true;
    return this.fetchSnapshot('bot.open', {
      // A look under way would answer without opening anything.
      force: this.snapshotInFlight?.kind === 'bot.snapshot',
      // Events went by unread while no view was open.
      resync: true,
    });
  }

  /** Just for the first menu bar drawing. Settings need the full provider check. */
  async preview() {
    const [bot, home] = await Promise.all([
      this.sendCommand('bot.snapshot', { current: true }, 'bot.snapshot'),
      this.sendCommand('bot.home.read', {}, 'bot.home.page'),
    ]);
    if (bot.type === 'bot.snapshot' && home.type === 'bot.home.page')
      return { snapshot: bot.snapshot, messages: home.messages };
  }

  refresh(current = false): Promise<BotSnapshot> {
    this.assertNotDisposed();
    return this.fetchSnapshot(this.snapshotCommandType(), {
      current,
      force: true,
      resync: true,
    });
  }

  readHome(options?: { before?: string }): Promise<BotCommandOutcome<BotHomePage>> {
    return options?.before === undefined
      ? this.readLatestHome()
      : this.readOlderHome(options.before);
  }

  private async readLatestHome(): Promise<BotCommandOutcome<BotHomePage>> {
    const generation = this.syncGeneration;
    const readOrder = ++this.latestHomeReadOrder;
    this.liveHomeDuringRead.set(readOrder, []);
    this.markHomeJoinEdge();
    try {
      const reply = await this.sendCommand('bot.home.read', {}, 'bot.home.page');
      if (reply.type === 'bot.result') return toFailureOutcome(reply);
      const page: BotHomePage = { messages: reply.messages };
      if (reply.nextCursor !== undefined) page.nextCursor = reply.nextCursor;

      if (this.snapshotInFlight?.resync) {
        this.homeResyncPending = true;
      } else if (generation === this.syncGeneration && readOrder === this.latestHomeReadOrder) {
        const { homeMessages, homeNextCursor } = mergeLatestHomePage(
          this.state,
          this.homeJoinEdge,
          reply.messages,
          reply.nextCursor,
          this.liveHomeDuringRead.get(readOrder) ?? [],
        );
        this.homeJoinEdge = undefined;
        this.homeResyncPending = false;
        if (this.olderHomeResyncPending !== homeNextCursor) this.olderHomeResyncPending = null;
        this.publish({
          ...this.state,
          homeMessages,
          homeLoaded: true,
          homeNextCursor,
          homeLive: homeMessages.reduce(rowsAfter, this.state.homeLive),
        });
      }

      return { ok: true, ...page };
    } finally {
      this.liveHomeDuringRead.delete(readOrder);
    }
  }

  private async readOlderHome(before: string): Promise<BotCommandOutcome<BotHomePage>> {
    const generation = this.syncGeneration;
    const readOrder = ++this.olderHomeReadOrder;
    this.olderHomeLatestOrder.set(before, readOrder);
    this.olderHomeInFlight.set(readOrder, before);
    try {
      const reply = await this.sendCommand('bot.home.read', { before }, 'bot.home.page');
      if (reply.type === 'bot.result') return toFailureOutcome(reply);
      const page: BotHomePage = { messages: reply.messages };
      if (reply.nextCursor !== undefined) page.nextCursor = reply.nextCursor;

      if (this.snapshotInFlight?.resync) {
        if (generation === this.syncGeneration && before === this.state.homeNextCursor) {
          this.olderHomeResyncPending = before;
        }
      } else if (
        generation === this.syncGeneration &&
        readOrder === (this.olderHomeLatestOrder.get(before) ?? 0) &&
        before === this.state.homeNextCursor
      ) {
        this.clearOlderHomeTracking(before);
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
      this.olderHomeInFlight.delete(readOrder);
      if (!this.hasOlderHomeInFlight(before)) this.olderHomeLatestOrder.delete(before);
    }
  }

  /**
   * Lets go of older messages, which come back page by page. Each one loaded
   * costs the chat time on every frame. A few extra stay, so it does not run
   * for every new message. Says whether any went.
   */
  dropOlderHome(): boolean {
    const { homeMessages } = this.state;
    if (homeMessages.length <= HOME_AT_REST * 2) return false;
    const kept = homeMessages.slice(-HOME_AT_REST);
    this.publish({ ...this.state, homeMessages: kept, homeNextCursor: kept[0].id });
    return true;
  }

  /**
   * With a suggested task, Bot reads its brief along with your words. They show
   * from now on: saving them can wait on other work of Bot's, and their event on a resync.
   */
  async sendHomeMessage(
    text: string,
    task?: CommandInput<'bot.home.send'>['task'],
  ): Promise<BotCommandOutcome<{ messageId: string }>> {
    const input = { text, ...(task && { task }) };
    const id = newRequestId();
    this.publish({
      ...this.state,
      homeSending: [
        ...this.state.homeSending,
        { kind: 'user', id, at: Date.now(), text, delivery: 'queued' },
      ],
    });
    let messageId: string | undefined;
    try {
      const reply = await this.sendCommand('bot.home.send', input, 'bot.home.queued', id);
      if (reply.type === 'bot.result') return toFailureOutcome(reply);
      ({ messageId } = reply);
      return { ok: true, messageId };
    } finally {
      this.settleSending(id, messageId);
    }
  }

  /** What did not go is no message. A laptop on an older version names a message itself. */
  private settleSending(id: string, messageId: string | undefined): void {
    if (messageId === id) return;
    this.publish({
      ...this.state,
      homeSending: this.state.homeSending.flatMap((message) => {
        if (message.id !== id) return [message];
        return messageId === undefined ? [] : [{ ...message, id: messageId }];
      }),
    });
  }

  withdrawHomeMessage(messageId: string): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.home.withdraw', { messageId });
  }

  stopHome(): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.home.stop', {});
  }

  reactToMessage(
    input: CommandInput<'bot.home.react'>,
  ): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.home.react', input);
  }

  answerProposal(
    input: CommandInput<'bot.proposal.answer'>,
  ): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.proposal.answer', input);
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

  async readActivity(
    commitmentId: string,
  ): Promise<BotCommandOutcome<{ seq: number; detail: BotActivityDetail }>> {
    const generation = this.syncGeneration;
    const fetchOrder = (this.detailFetchOrder.get(commitmentId) ?? 0) + 1;
    this.detailFetchOrder.set(commitmentId, fetchOrder);
    this.detailChanged.delete(commitmentId);
    this.detailInFlight.set(commitmentId, (this.detailInFlight.get(commitmentId) ?? 0) + 1);
    try {
      const reply = await this.sendCommand(
        'bot.activity.read',
        { commitmentId },
        'bot.activity.detail',
      );
      if (reply.type === 'bot.result') {
        if (
          reply.code === 'not-found' &&
          this.isCurrentDetailRead(commitmentId, generation, fetchOrder) &&
          Object.hasOwn(this.state.activityDetails, commitmentId)
        ) {
          this.publish({
            ...this.state,
            activityDetails: withoutKey(this.state.activityDetails, commitmentId),
          });
        }
        return toFailureOutcome(reply);
      }

      return this.applyActivityDetail(
        commitmentId,
        generation,
        fetchOrder,
        reply.seq,
        reply.detail,
      );
    } finally {
      const count = this.detailInFlight.get(commitmentId) ?? 0;
      if (count <= 1) this.detailInFlight.delete(commitmentId);
      else this.detailInFlight.set(commitmentId, count - 1);
      this.rereadChangedDetails();
    }
  }

  async listFiles(): Promise<BotCommandOutcome<{ seq: number; rows: BotFileRow[] }>> {
    const generation = this.syncGeneration;
    const fetchOrder = ++this.filesFetchOrder;
    this.filesInFlight += 1;
    try {
      const reply = await this.sendCommand('bot.files.list', {}, 'bot.files.rows');
      if (reply.type === 'bot.result') return toFailureOutcome(reply);

      if (this.snapshotInFlight?.resync) {
        this.filesResyncPending = true;
      } else if (
        generation === this.syncGeneration &&
        fetchOrder === this.filesFetchOrder &&
        reply.seq >= this.filesSeq
      ) {
        this.filesSeq = reply.seq;
        this.filesResyncPending = false;
        this.publish({
          ...this.state,
          files: reply.rows,
          filesLoaded: true,
        });
      }

      return { ok: true, seq: reply.seq, rows: reply.rows };
    } finally {
      this.filesInFlight -= 1;
    }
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
      if (reply.root !== undefined) result.root = reply.root;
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

  updateMemory(
    input: CommandInput<'bot.memory.update'>,
  ): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.memory.update', input);
  }

  cancelReminder(reminderId: string): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.reminder.cancel', { reminderId });
  }

  updateDelegation(
    input: CommandInput<'bot.delegation.update'>,
  ): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.delegation.update', input);
  }

  pause(): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.pause', {});
  }

  resume(): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.resume', {});
  }

  restart(): Promise<BotCommandOutcome<{ seq: number }>> {
    return this.sendResultCommand('bot.restart', {});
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

  /** Reads the newest page of a chat, or the one before a cursor. Its rows are kept while it is tracked. */
  async readChat(
    chat: string,
    options?: { before?: string },
  ): Promise<BotCommandOutcome<BotChatPage>> {
    const before = options?.before;
    const generation = this.syncGeneration;
    const input = before === undefined ? { chat } : { chat, before };
    const reply = await this.sendCommand('bot.chat.read', input, 'bot.chat.page');
    if (reply.type === 'bot.result') return toFailureOutcome(reply);
    const page: BotChatPage = { rows: reply.rows };
    if (reply.nextCursor !== undefined) page.nextCursor = reply.nextCursor;
    if (before !== undefined)
      this.updateChat(chat, (shown) => prependChatPage(shown, page, before));
    // It holds every row that came before it, unless rows were missed since it was asked for.
    else if (generation === this.syncGeneration)
      this.updateChat(chat, () => ({ ...page, loaded: true }));
    return { ok: true, ...page };
  }

  async updateChatSettings(
    input: CommandInput<'bot.chat.updateSettings'>,
  ): Promise<BotCommandOutcome<BotChatSettingsReceipt>> {
    const reply = await this.sendCommand('bot.chat.updateSettings', input, 'bot.chat.settings');
    if (reply.type === 'bot.result') return toFailureOutcome(reply);
    return { ok: true, fields: reply.fields, settingsRevision: reply.settingsRevision };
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
    this.state = withoutSaved(next);
    for (const listener of this.listeners) listener();
  }

  private updateChat(chat: string, change: (shown: BotChat) => BotChat): void {
    if (!this.trackedChats.has(chat)) return;
    const shown = Object.hasOwn(this.state.chats, chat) ? this.state.chats[chat] : UNREAD_CHAT;
    this.publish({ ...this.state, chats: { ...this.state.chats, [chat]: change(shown) } });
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

  private rejectPending(requestId: string, error: Error): void {
    const waiter = this.pending.get(requestId);
    if (!waiter) return;
    globalThis.clearTimeout(waiter.timeout);
    this.pending.delete(requestId);
    waiter.reject(error);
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

  private snapshotCommandType(): SnapshotCommandType {
    return this.state.snapshot === null && this.hasOpened ? 'bot.open' : 'bot.snapshot';
  }

  private fetchSnapshot(
    kind: SnapshotCommandType,
    options: SnapshotFetchOptions,
  ): Promise<BotSnapshot> {
    const callerPromise = new Promise<BotSnapshot>((resolve, reject) => {
      this.snapshotWaiters.push({ resolve, reject });
    });
    const previous = this.snapshotInFlight;
    if (previous && !options.force) {
      if (options.seedBatches) this.bufferedBatches.push(...options.seedBatches);
      if (options.resync && !previous.resync) {
        previous.resync = true;
        this.beginResync();
      }
      return callerPromise;
    }

    const token = ++this.snapshotToken;
    if (previous) {
      this.rejectPending(
        previous.requestId,
        new BotClientError('command-failed', 'A newer Bot snapshot request replaced this one.'),
      );
    }
    const requestId = newRequestId();
    this.bufferedBatches = options.seedBatches ? [...options.seedBatches] : [];
    const resync = options.resync || (previous?.resync ?? false);
    if (resync) this.beginResync();
    this.snapshotInFlight = {
      token,
      requestId,
      kind,
      resync,
    };

    this.publish({
      ...this.state,
      status: this.state.snapshot ? this.state.status : 'loading',
      syncing: true,
      error: null,
    });

    const command: BotCommand =
      kind === 'bot.snapshot' && options.current
        ? { type: kind, requestId, current: true }
        : { type: kind, requestId };
    void this.dispatchCommand(command, 'bot.snapshot', true)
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
    if (this.disposed || token !== this.snapshotToken || !this.snapshotInFlight) return;

    const previousSeq = this.state.snapshot?.seq ?? -1;
    const { resync } = this.snapshotInFlight;
    const buffered = this.bufferedBatches;
    this.snapshotInFlight = null;
    this.bufferedBatches = [];

    const snapshot: BotSnapshot = {
      ...received,
      activity: sortActivityRows(received.activity),
    };
    const applied = this.applyBatches(
      {
        ...this.state,
        status: 'ready',
        syncing: false,
        snapshot,
        homeLive: snapshot.home.busy ? this.state.homeLive : [],
        activityDetails: pruneActivityDetails(
          this.state.activityDetails,
          snapshot,
          this.detailReadSeq,
        ),
        error: null,
      },
      snapshot,
      buffered,
    );

    let error: string | null = null;
    if (applied.remaining.length > 0) {
      const progressed = applied.snapshot.seq > previousSeq;
      this.stalledGapRefetches = progressed ? 0 : this.stalledGapRefetches + 1;
      if (this.stalledGapRefetches <= MAX_STALLED_GAP_REFETCHES) {
        this.publish(applied.state);
        void this.fetchSnapshot('bot.snapshot', {
          force: true,
          resync: true,
          seedBatches: applied.remaining,
        }).catch(() => undefined);
        return;
      }
      error = 'Bot event stream sequence gap could not be resolved.';
    }

    this.stalledGapRefetches = 0;
    if (resync) this.filesSeq = Math.max(this.filesSeq, snapshot.seq);
    this.publish({ ...applied.state, error });
    this.settleSnapshotWaiters({ ok: true, snapshot: applied.snapshot });
    if (resync) this.refreshLoadedViews();
    else this.rereadChangedDetails();
  }

  private isCurrentDetailRead(
    commitmentId: string,
    generation: number,
    fetchOrder: number,
  ): boolean {
    return (
      !this.snapshotInFlight?.resync &&
      generation === this.syncGeneration &&
      fetchOrder === (this.detailFetchOrder.get(commitmentId) ?? 0)
    );
  }

  private applyActivityDetail(
    commitmentId: string,
    generation: number,
    fetchOrder: number,
    seq: number,
    detail: BotActivityDetail,
  ): BotCommandOutcome<{ seq: number; detail: BotActivityDetail }> {
    if (this.snapshotInFlight?.resync) {
      this.detailResyncPending.add(commitmentId);
      return {
        ok: false,
        code: 'stale',
        message: 'Activity detail read was invalidated by a Bot resync.',
      };
    }
    const previousSeq = this.detailReadSeq.get(commitmentId) ?? -1;
    if (!this.isCurrentDetailRead(commitmentId, generation, fetchOrder) || seq < previousSeq) {
      return {
        ok: false,
        code: 'stale',
        message: 'Activity detail read was superseded by a newer Bot state.',
      };
    }
    const reconciled = reconcileDetailWithSnapshot(
      detail,
      this.state.snapshot,
      seq,
      this.activityRowSeq.get(commitmentId) ?? -1,
    );
    if (!reconciled) {
      return {
        ok: false,
        code: 'not-found',
        message: 'Commitment is no longer present in the current Bot state.',
      };
    }
    this.detailReadSeq.set(commitmentId, seq);
    this.detailResyncPending.delete(commitmentId);
    this.publish({
      ...this.state,
      activityDetails: { ...this.state.activityDetails, [commitmentId]: reconciled },
    });
    return {
      ok: true,
      seq: Math.max(seq, this.state.snapshot?.seq ?? seq),
      detail: reconciled,
    };
  }

  private hasOlderHomeInFlight(cursor: string): boolean {
    for (const before of this.olderHomeInFlight.values()) {
      if (before === cursor) return true;
    }
    return false;
  }

  private clearOlderHomeTracking(cursor: string): void {
    this.olderHomeLatestOrder.delete(cursor);
    for (const [readOrder, before] of this.olderHomeInFlight.entries()) {
      if (before === cursor) this.olderHomeInFlight.delete(readOrder);
    }
    if (this.olderHomeResyncPending === cursor) this.olderHomeResyncPending = null;
  }

  private markHomeJoinEdge(): void {
    if (this.homeJoinEdge !== undefined) return;
    this.homeJoinEdge = this.state.homeMessages.at(-1)?.id ?? null;
  }

  /** Invalidates in-flight view reads so pre-resync replies cannot populate the cache. */
  private beginResync(): void {
    this.syncGeneration += 1;
    this.markHomeJoinEdge();
    if (this.liveHomeDuringRead.size > 0) this.homeResyncPending = true;
    const currentHomeCursor = this.state.homeNextCursor;
    const retryOlderHome =
      currentHomeCursor !== undefined &&
      (this.olderHomeResyncPending === currentHomeCursor ||
        this.hasOlderHomeInFlight(currentHomeCursor));
    this.olderHomeResyncPending = retryOlderHome ? currentHomeCursor : null;
    this.olderHomeInFlight.clear();
    this.olderHomeLatestOrder.clear();
    if (this.filesInFlight > 0) this.filesResyncPending = true;
    for (const commitmentId of this.detailInFlight.keys()) {
      this.detailResyncPending.add(commitmentId);
    }
  }

  /**
   * Applies consecutive batches for the snapshot's bot. Stops at the first
   * batch that skips a seq or names another bot and returns it with the rest.
   */
  private applyBatches(
    state: BotClientState,
    snapshot: BotSnapshot,
    batches: readonly BotBatch[],
  ): { state: BotClientState; snapshot: BotSnapshot; remaining: BotBatch[] } {
    let next = state;
    let current = snapshot;
    for (const [index, batch] of batches.entries()) {
      if (batch.botId === current.botId && batch.seq <= current.seq) continue;
      if (batch.botId !== current.botId || batch.seq !== current.seq + 1) {
        return { state: next, snapshot: current, remaining: batches.slice(index) };
      }
      const applied = applyBatch(next, current, batch, this.detailReadSeq);
      next = applied.state;
      current = applied.snapshot;
      if (applied.filesUpdated) this.filesSeq = Math.max(this.filesSeq, batch.seq);
      for (const commitmentId of applied.activityChangedIds) {
        this.activityRowSeq.set(commitmentId, batch.seq);
        this.detailChanged.add(commitmentId);
      }
      for (const commitmentId of applied.activityRemovedIds) {
        this.activityRowSeq.delete(commitmentId);
        this.detailChanged.delete(commitmentId);
      }
      for (const event of batch.events) {
        if (event.kind !== 'homeMessage') continue;
        for (const liveDuring of this.liveHomeDuringRead.values()) liveDuring.push(event.message);
      }
    }
    return { state: next, snapshot: current, remaining: [] };
  }

  /**
   * Reads each open detail a batch changed, since the batch carries only its
   * row. A read already in flight is left to finish and followed by one more
   * if it missed the change, so frequent batches never keep superseding reads.
   */
  private rereadChangedDetails(): void {
    if (this.snapshotInFlight?.resync) return;
    for (const commitmentId of [...this.detailChanged]) {
      if (this.detailInFlight.has(commitmentId)) continue;
      this.detailChanged.delete(commitmentId);
      const changedAt = this.activityRowSeq.get(commitmentId) ?? -1;
      const readAt = this.detailReadSeq.get(commitmentId) ?? -1;
      if (!this.trackedDetails.has(commitmentId) || changedAt <= readAt) continue;
      void this.readActivity(commitmentId).catch(() => undefined);
    }
  }

  /** Refetches every loaded or invalidated in-flight view whose events may have been missed. */
  private refreshLoadedViews(): void {
    if (this.state.homeLoaded || this.liveHomeDuringRead.size > 0 || this.homeResyncPending) {
      this.homeResyncPending = false;
      void this.readHome().catch(() => undefined);
    }
    const olderCursor = this.state.homeNextCursor;
    const retryOlderHome =
      olderCursor !== undefined &&
      (this.olderHomeResyncPending === olderCursor || this.hasOlderHomeInFlight(olderCursor));
    this.olderHomeResyncPending = null;
    if (retryOlderHome) {
      void this.readHome({ before: olderCursor }).catch(() => undefined);
    }
    if (this.state.filesLoaded || this.filesInFlight > 0 || this.filesResyncPending) {
      this.filesResyncPending = false;
      void this.listFiles().catch(() => undefined);
    }
    const activeIds = new Set(this.state.snapshot?.activity.map((row) => row.commitmentId) ?? []);
    const detailIds = new Set<string>([
      ...this.trackedDetails.keys(),
      ...this.detailInFlight.keys(),
      ...this.detailResyncPending,
    ]);
    this.detailResyncPending.clear();
    for (const commitmentId of detailIds) {
      if (!activeIds.has(commitmentId)) continue;
      void this.readActivity(commitmentId).catch(() => undefined);
    }
    for (const chat of this.trackedChats.keys()) void this.readChat(chat).catch(() => undefined);
    if (this.state.snapshot?.home.busy) void this.readHomeLive().catch(() => undefined);
  }

  /** Reads back what Home did in the turn under way while its rows went by unread. */
  private async readHomeLive(): Promise<void> {
    const generation = this.syncGeneration;
    const chat = this.state.snapshot?.home.activeAppSessionId;
    if (chat === undefined) return;
    const reply = await this.sendCommand('bot.chat.read', { chat }, 'bot.chat.page');
    const home = this.state.snapshot?.home;
    if (reply.type === 'bot.result' || generation !== this.syncGeneration) return;
    if (!home?.busy || home.activeAppSessionId !== chat) return;
    const rows = turnUnderWay(reply.rows);
    this.publish({ ...this.state, homeLive: this.state.homeMessages.reduce(rowsAfter, rows) });
  }

  private triggerResync(seedBatches?: readonly BotBatch[]): void {
    if (this.disposed) return;
    if (this.state.snapshot === null && !this.hasOpened && this.snapshotInFlight === null) return;
    const options: SnapshotFetchOptions = { force: true, resync: true };
    if (seedBatches && seedBatches.length > 0) options.seedBatches = seedBatches;
    void this.fetchSnapshot(this.snapshotCommandType(), options).catch(() => undefined);
  }

  private handleReconnect(): void {
    if (this.disposed) return;
    // Direct replies travel only on the socket that sent the command. The
    // snapshot request is left for triggerResync to replace.
    const snapshotRequestId = this.snapshotInFlight?.requestId;
    const error = new BotClientError(
      'disconnected',
      'Connection was lost before DROIDEX answered.',
    );
    for (const requestId of [...this.pending.keys()]) {
      if (requestId !== snapshotRequestId) this.rejectPending(requestId, error);
    }
    this.triggerResync();
  }

  private handleRuntimeReplaced(resentRequestIds: ReadonlySet<string>): void {
    if (this.disposed) return;
    const snapshotRequestId = this.snapshotInFlight?.requestId;
    const error = new BotClientError(
      'runtime-replaced',
      'The DROIDEX runtime restarted before answering.',
    );
    for (const requestId of [...this.pending.keys()]) {
      if (requestId !== snapshotRequestId && !resentRequestIds.has(requestId)) {
        this.rejectPending(requestId, error);
      }
    }
    if (snapshotRequestId === undefined || !resentRequestIds.has(snapshotRequestId)) {
      this.triggerResync();
    }
  }

  private handleServerEvent(event: ServerEvent): void {
    if (this.disposed) return;
    if (event.type === 'connection') {
      if (event.status === 'connected' && this.snapshotInFlight === null) this.triggerResync();
      return;
    }
    if (event.type === 'error') {
      this.handleBridgeError(event);
      return;
    }
    if (event.type === 'bot.batch') {
      this.handleBotBatch(event);
      return;
    }
    if (event.type === 'bot.chat.live') {
      this.handleChatLive(event);
      return;
    }
    if (isBotReply(event)) this.handleBotReply(event);
  }

  private handleChatLive({ chat, row, streaming }: BotChatLive): void {
    if (row) {
      this.updateChat(chat, (shown) => ({ ...shown, rows: appendRow(shown.rows, row) }));
      // The conversation has the user's messages from the batch.
      if (chat === this.state.snapshot?.home.activeAppSessionId && row.author !== 'user')
        this.publish({ ...this.state, homeLive: appendRow(this.state.homeLive, row) });
    }
    if (streaming === undefined) return;
    const activityDetails = applyChildTurn(this.state.activityDetails, chat, streaming);
    if (activityDetails !== this.state.activityDetails)
      this.publish({ ...this.state, activityDetails });
  }

  private handleBridgeError(event: BridgeErrorEvent): void {
    if (event.code === 'bridge.resync_required') {
      this.triggerResync();
      return;
    }
    if (!event.requestId) return;
    const code = BRIDGE_ERROR_CODES[event.code ?? ''] ?? 'command-failed';
    this.rejectPending(event.requestId, new BotClientError(code, event.message));
  }

  private handleBotBatch(batch: BotBatch): void {
    const reading = this.snapshotInFlight;
    if (reading) this.bufferedBatches.push(batch);
    const current = this.state.snapshot;
    // Opening can wait long for Home to wake, and what happens meanwhile shows at once.
    if (!current || reading?.resync) return;
    const applied = this.applyBatches(this.state, current, [batch]);
    if (applied.state !== this.state) this.publish(applied.state);
    if (reading) return;
    if (applied.remaining.length > 0) this.triggerResync(applied.remaining);
    else this.rereadChangedDetails();
  }

  private handleBotReply(reply: BotReply): void {
    const waiter = this.pending.get(reply.requestId);
    if (!waiter) return;
    globalThis.clearTimeout(waiter.timeout);
    this.pending.delete(reply.requestId);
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
    requestId = newRequestId(),
  ): Promise<Extract<BotReply, { type: Expected }> | BotResultFailureReply> {
    this.assertNotDisposed();
    const validated = botCommandSchema.safeParse({ ...input, type, requestId });
    if (!validated.success) {
      return Promise.reject(
        new BotClientError(
          'invalid-command',
          `Invalid ${type} command: ${formatZodIssue(validated.error)}`,
        ),
      );
    }
    return this.dispatchCommand(validated.data, expectedReply, false);
  }

  private dispatchCommand<Expected extends BotReply['type']>(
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
        this.rejectPending(
          command.requestId,
          new BotClientError('disconnected', 'DROIDEX is not connected.'),
        );
      }
    });
  }
}
