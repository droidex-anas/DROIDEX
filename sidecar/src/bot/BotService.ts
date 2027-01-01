import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  BOT_HOME_SETTING_FIELDS,
  BOT_MEMORY_LIMIT,
  type BotCommand,
  type BotDecisionChoice,
  type BotEvent,
  type BotFileRow,
  type BotHomeSettings,
  type BotLogin,
  type BotServerEvent,
  type BotSnapshot,
  type Teammate,
  type UsageLimit,
} from '@droidex/protocol';
import { botServerEventTable } from '@droidex/protocol/wire';
import { movedPath, pathWithin } from '../filesystemPaths.js';
import { STANDARD_POOL } from '../providers/droid/factoryUsage.js';
import type { HarnessLimitRow, HarnessLimits } from '../providers/harnessLimits.js';
import { objectValue } from '../values.js';
import {
  ALLOW_ANY_FOLDER,
  ALLOW_FOLDER,
  cancelCommitment,
  childrenOf,
  endCommitmentWatches,
  giveToHome,
  pauseCommitment,
  queueForHome,
  recordOutput,
  resumeCommitment,
  stopChild,
  tellHome,
  unreleasedUserStop,
} from './commitments.js';
import {
  answerReachesHome,
  askUserInstead,
  asksKey,
  awaitsUser,
  closeQuestion,
  decisionsOf,
  endHomeSteps,
  expireGrants,
  holdsHome,
  decisionView,
  endRequest,
  expireDecision,
  finishSettlement,
  putOff,
  type PutOffBy,
  recoverDecisions,
  isHeldByUser,
  refreshBlockers,
  spendGrant,
  stalePolicyDecisions,
  voidApprovals,
  type CallbackOutcome,
} from './decisions.js';
import type { AppAnswer } from './appUse.js';
import type { ChatNewsLine } from './chatNews.js';
import { addTeammateAnswer, addToTeammates, recoverTeammateTalk } from './teammateTalk.js';
import { isLookDue, recentlyDeclined } from './teammateLook.js';
import { recoverProposalReading, revertReadingIfActive } from './teammateProposal.js';
import { editedMemory, forget, remember } from './botMemory.js';
import {
  addDivider,
  addFailureNotice,
  addHomeMessage,
  markDelivery,
  reactToBot,
  reactToUser,
} from './homeConversation.js';
import { activePrWatch, addPrWatch, closePrWatch, standingPrWatch } from './prWatchRecord.js';
import {
  localTime,
  nextTime,
  reminderKey,
  reminderRows,
  removeReminders,
  rhythmNote,
} from './reminders.js';
import {
  childQuiet,
  childStopped,
  noteStandstills,
  tellStandstills,
  type ChildEnding,
} from './childSupervision.js';
import type { MergeOutcome } from './prMerge.js';
import { recordStatusChanges, showEvent } from './timeline.js';
import { activityDetail, activityRow, activityRows } from './views.js';
import type { ArtifactOrigin } from './evidenceSchema.js';
import {
  BotStore,
  activeChild,
  takesChildren,
  homeChanging,
  isActiveChildIntent,
  isOpenCommitment,
  isPaused,
  ownerOf,
  newBotRecord,
  newChatWatch,
  type BotChatWatch,
  type BotCommitment,
  type BotChildLaunch,
  type BotDecision,
  type BotHandedTask,
  type BotHomeDelivery,
  type BotHomeSegment,
  type BotInboxItem,
  type BotIntent,
  type BotOutput,
  type BotPrWatch,
  type BotRecord,
  type BotTimelineEvent,
  type BotWatch,
  COALESCE_MS,
  helpersOf,
} from './botStore.js';
import { pushBranch } from './childBase.js';
import { isFree, newsIn } from './childDeliveries.js';
import { isLoginEnabled } from './botRoles.js';
import { hasCurrentTools, lowerHelpers } from './childScope.js';
import { holdHome, releaseHome, shownHold } from './homeHolds.js';

export const DROID_CORE_POOL = 'Droid Core';
/** How long a reading is used without asking for a new one. */
export const SAMPLE_FRESH_MS = 60_000;
/** What an admitted turn is taken to cost until a reading shows it. */
const UNREAD_TURN_PERCENT = 2;
/** What others on the account may use a minute, unseen: a whole window in twenty. */
const UNREAD_MINUTE_PERCENT = 5;

export type BotDroidPool = 'standard' | 'core';
export type BotQuotaReader = Pick<HarnessLimits, 'read'>;
export type BotAdmissionOutcome = ReturnType<typeof checkAdmission> | 'paused';
type ChildReservation = BotIntent | Exclude<BotAdmissionOutcome, 'admitted'>;

type BotBatch = Extract<BotServerEvent, { type: 'bot.batch' }>;
type ProfileChanges = Extract<BotCommand, { type: 'bot.profile.update' }>['changes'];
export type BotDelegationUpdate = Extract<
  BotCommand,
  { type: 'bot.delegation.update' }
>['delegation'];
type RulesUpdate = Extract<BotCommand, { type: 'bot.rules.update' }>['rules'];
type DecisionSettlement = NonNullable<BotDecision['settlement']>;
type EffectKey = Pick<BotIntent, 'actionId' | 'fingerprint'>;
type HomeRequestFields = NonNullable<BotRecord['home']['request']>['fields'];
export type BotHomeSettingsCommand = Pick<
  Extract<BotCommand, { type: 'bot.home.updateSettings' }>,
  'requestId' | 'expectedGeneration' | 'expectedRevision' | 'changes' | 'interrupt'
>;
/** What a snapshot shows of the harnesses' own state, which the record never holds. */
export type BotHarnessView = Pick<BotSnapshot, 'quota' | 'customize'>;

export class BotMutationError extends Error {
  constructor(
    readonly code: 'stale' | 'not-found' | 'refused' | 'invalid',
    message: string,
    readonly current?: { revision?: number; epoch?: number; generation?: number; text?: string },
  ) {
    super(message);
  }
}

/** The user stopped the child that held this role, and has not allowed another in its place. */
export class UserStopError extends BotMutationError {
  constructor(readonly stopped: BotChildLaunch) {
    super(
      'refused',
      stopped.owner
        ? `The user stopped your helper ${stopped.appSessionId} (${stopped.title}). Start none in its place: go on without it.`
        : `The user stopped child ${stopped.appSessionId} in this role and has not allowed a replacement.`,
    );
  }
}

function checkRevision(expected: number, current: { revision: number; text?: string }): void {
  if (expected !== current.revision) {
    throw new BotMutationError('stale', 'The Bot record has changed. Read it and retry.', current);
  }
}

/**
 * The receipt key of a settings request that may start. Nothing when it is the
 * last one recorded. An earlier one is stale even at the same revision, as when
 * every change since was rejected.
 */
export function admitHomeRequest(
  bot: BotRecord,
  command: BotHomeSettingsCommand,
): EffectKey | undefined {
  const { home } = bot;
  const key = requestKey(command.requestId, 'settings', command.changes);
  const recorded = findIntent(bot, key) !== undefined;
  if (recorded && home.request?.requestId === command.requestId) return undefined;
  const { generation, settingsRevision: revision } = home;
  if (
    recorded ||
    command.expectedGeneration !== generation ||
    command.expectedRevision !== revision
  ) {
    throw new BotMutationError('stale', 'Its settings changed in the meantime. Try again.', {
      revision,
      generation,
    });
  }
  if (homeChanging(home)) {
    throw new BotMutationError('refused', 'It is still moving to the settings you chose last.');
  }
  return key;
}

/** Home always runs on an account the user lets Bot use. */
function requireHomeAccount(
  settings: BotRecord['home']['settings'],
  delegation: Pick<BotDelegationUpdate, 'logins'>,
): void {
  if (settings && !isLoginEnabled(settings.login, delegation))
    throw new BotMutationError(
      'refused',
      'It thinks with this account. Move it to another one before you turn this one off.',
    );
}

function settleHomeFields(
  home: BotRecord['home'],
  requestId: string,
  outcome: { state: 'applied' } | { state: 'rejected'; reason: string },
): void {
  const { request } = home;
  if (request?.requestId !== requestId || !homeChanging(home)) {
    throw new BotMutationError('stale', 'That Home settings request has already settled.');
  }
  for (const field of BOT_HOME_SETTING_FIELDS) {
    if (request.fields[field]?.state === 'pending') request.fields[field] = { ...outcome };
  }
  delete home.switching;
}

export type BotAdmissionSample =
  | { kind: 'unavailable' }
  | { kind: 'unmetered' }
  | {
      kind: 'metered';
      observedAt: number;
      // The quota reader supplies the selected pool's windows and any shared windows.
      windows: readonly { usedPercent: number; resetsAt?: number }[];
      requiresExtraUsage?: boolean;
      // Windows that still bound admission when paid extra usage covers an exhausted plan pool.
      extraUsageWindows?: readonly { usedPercent: number; resetsAt?: number }[];
      /** The extra usage is a sum of money rather than a share of a limit. */
      isPaidBalance?: true;
    };

function currentWindow(window: { usedPercent: number; resetsAt?: number }, now: number): boolean {
  const { usedPercent, resetsAt } = window;
  return (
    Number.isFinite(usedPercent) &&
    usedPercent >= 0 &&
    usedPercent <= 100 &&
    (resetsAt === undefined || (Number.isSafeInteger(resetsAt) && resetsAt > now))
  );
}

type MeteredSample = Extract<BotAdmissionSample, { kind: 'metered' }>;
interface ParsedLimitWindow {
  usedPercent: number;
  resetsAt?: number;
  observedAt: number;
}

function isCurrentSample(sample: MeteredSample, now: number): boolean {
  const { observedAt } = sample;
  if (!Number.isSafeInteger(observedAt) || observedAt < 0 || observedAt > now) return false;
  if (sample.windows.length === 0) return false;
  if (!sample.windows.every((window) => currentWindow(window, now))) return false;
  return sample.extraUsageWindows?.every((window) => currentWindow(window, now)) ?? true;
}

export function checkAdmission(
  policy: Pick<BotRecord['delegation'], 'quotaShare' | 'unmetered' | 'extraUsage'>,
  sample: BotAdmissionSample,
  admittedAt: readonly number[] | undefined,
  now: number,
): 'admitted' | 'stale' | 'at-line' | 'unmetered' | 'extra-usage' {
  if (sample.kind === 'unmetered') return policy.unmetered ? 'admitted' : 'unmetered';
  if (sample.kind === 'unavailable' || !isCurrentSample(sample, now)) return 'stale';
  if (sample.requiresExtraUsage) {
    if (!policy.extraUsage) return 'extra-usage';
    if (!sample.extraUsageWindows || !isFresh(sample, now)) return 'stale';
  }
  const bounding = sample.requiresExtraUsage ? (sample.extraUsageWindows ?? []) : sample.windows;
  const unread = unreadUsage(sample, admittedAt, now);
  // No reading says what share of a balance a turn uses, so each one waits for a reading of its own.
  if (sample.isPaidBalance && unread > 0) return 'stale';
  const used = Math.max(...bounding.map(({ usedPercent }) => usedPercent));
  if (used >= policy.quotaShare) return 'at-line';
  return used + unread >= policy.quotaShare ? 'stale' : 'admitted';
}

function isFresh({ observedAt }: MeteredSample, now: number): boolean {
  return now - observedAt < SAMPLE_FRESH_MS;
}

/** What is taken to have been used since this reading: by the turns admitted, and by others on the account. */
export function unreadUsage(
  { observedAt }: MeteredSample,
  admittedAt: readonly number[] | undefined,
  now: number,
): number {
  const minutes = Math.floor((now - observedAt) / SAMPLE_FRESH_MS);
  return (
    turnsSince(observedAt, admittedAt).length * UNREAD_TURN_PERCENT +
    minutes * UNREAD_MINUTE_PERCENT
  );
}

function turnsSince(time: number, admittedAt: readonly number[] = []): number[] {
  return admittedAt.filter((at) => at >= time);
}

function consumeAdmission(
  draft: BotRecord,
  login: string,
  reading: BotAdmissionSample,
): BotAdmissionOutcome {
  if (draft.paused) return 'paused';
  const now = Date.now();
  const { admittedAt } = draft.admission;
  const outcome = checkAdmission(draft.delegation, reading, admittedAt[login], now);
  if (outcome === 'admitted' && reading.kind === 'metered')
    admittedAt[login] = [...turnsSince(reading.observedAt, admittedAt[login]), now];
  return outcome;
}

function parseLimitWindow(
  window: HarnessLimitRow['windows'][number],
  fallbackObservedAt: number | undefined,
): ParsedLimitWindow | undefined {
  const observedAt = window.observedAt ?? fallbackObservedAt;
  if (observedAt === undefined || !Number.isSafeInteger(observedAt) || observedAt < 0) {
    return undefined;
  }
  if (window.resets_at === null) return { usedPercent: window.used_pct, observedAt };
  const resetsAt = Date.parse(window.resets_at);
  if (!Number.isSafeInteger(resetsAt)) return undefined;
  return { usedPercent: window.used_pct, resetsAt, observedAt };
}

function parseAllLimitWindows(
  rows: readonly HarnessLimitRow['windows'][number][],
  fallbackObservedAt: number | undefined,
): ParsedLimitWindow[] | undefined {
  const parsed: ParsedLimitWindow[] = [];
  for (const row of rows) {
    const window = parseLimitWindow(row, fallbackObservedAt);
    if (!window) return undefined;
    parsed.push(window);
  }
  return parsed;
}

function toSampleWindows(windows: readonly ParsedLimitWindow[]) {
  return windows.map(({ usedPercent, resetsAt }) => ({
    usedPercent,
    ...(resetsAt !== undefined ? { resetsAt } : {}),
  }));
}

function extraUsageForRow(
  row: HarnessLimitRow,
  pool: BotDroidPool,
  poolWindows: readonly ParsedLimitWindow[],
  allWindows: readonly ParsedLimitWindow[],
  sharedWindows: readonly ParsedLimitWindow[],
): Pick<MeteredSample, 'requiresExtraUsage' | 'extraUsageWindows' | 'isPaidBalance'> {
  if (
    row.harness === 'droid' &&
    pool !== 'core' &&
    row.afterStandard === 'extra_usage' &&
    poolWindows.some((window) => window.usedPercent >= 100)
  ) {
    if (row.extra?.kind !== 'extra_balance' || row.extra.cents <= 0) {
      return { requiresExtraUsage: true };
    }
    const remaining = poolWindows.filter((window) => window.usedPercent < 100);
    return {
      requiresExtraUsage: true,
      extraUsageWindows: toSampleWindows([...remaining, ...sharedWindows]),
      isPaidBalance: true,
    };
  }
  if (
    row.harness === 'claude' &&
    row.extra?.kind === 'extra_usage' &&
    allWindows.some((window) => window.usedPercent >= 100)
  ) {
    if (row.extra.usedPercent === undefined) return { requiresExtraUsage: true };
    const remaining = allWindows.filter((window) => window.usedPercent < 100);
    return {
      requiresExtraUsage: true,
      extraUsageWindows: [...toSampleWindows(remaining), { usedPercent: row.extra.usedPercent }],
    };
  }
  return {};
}

export function admissionSampleFromLimitRow(
  row: HarnessLimitRow | undefined,
  pool: BotDroidPool = 'standard',
): BotAdmissionSample {
  if (!row?.signed_in) return { kind: 'unavailable' };
  if (row.unavailable === 'no_plan_limits') return { kind: 'unmetered' };
  if (row.unavailable !== undefined) return { kind: 'unavailable' };

  const targetPool = pool === 'core' ? DROID_CORE_POOL : STANDARD_POOL;
  const poolRows =
    row.harness === 'droid'
      ? row.windows.filter((window) => window.pool === targetPool)
      : row.windows;
  const sharedRows =
    row.harness === 'droid' ? row.windows.filter((window) => window.pool === null) : [];
  if (poolRows.length === 0) return { kind: 'unavailable' };

  const poolWindows = parseAllLimitWindows(poolRows, row.observedAt);
  const sharedWindows = parseAllLimitWindows(sharedRows, row.observedAt);
  if (!poolWindows || !sharedWindows) return { kind: 'unavailable' };

  const allWindows = [...poolWindows, ...sharedWindows];
  const observedAt = Math.min(...allWindows.map((window) => window.observedAt));
  return {
    kind: 'metered',
    observedAt,
    windows: toSampleWindows(allWindows),
    ...extraUsageForRow(row, pool, poolWindows, allWindows, sharedWindows),
  };
}

export function loginKey(login: BotLogin): string {
  return login.droidProfile === undefined
    ? login.provider
    : `${login.provider}:${login.droidProfile}`;
}

function endTurn(home: BotRecord['home']): void {
  home.busy = false;
  delete home.answering;
}

/** Whether a turn has been handed this message, which the user can take back no more. */
function isHandedOver({ delivery }: Readonly<BotRecord>, messageId: string): boolean {
  return delivery?.messageIds.includes(messageId) === true;
}

function snapshotFields(bot: BotRecord) {
  return {
    paused: bot.paused,
    profile: bot.profile,
    instructions: bot.instructions,
    memory: bot.memory,
    home: {
      ...bot.home,
      queued: bot.home.queued.filter(({ messageId }) => !isHandedOver(bot, messageId)),
      waiting: shownHold(bot),
    },
    delegation: bot.delegation,
    rules: bot.rules,
    reminders: reminderRows(bot),
  };
}

function commitEvents(
  before: BotRecord | undefined,
  after: BotRecord,
  { projectFiles, projectHarnesses }: BotProjections,
): BotEvent[] {
  const previous = new Map(before && Object.entries(snapshotFields(before)));
  const changes = {
    ...Object.fromEntries(
      Object.entries(snapshotFields(after)).filter(
        ([key, value]) => !isDeepStrictEqual(previous.get(key), value),
      ),
    ),
    ...(before &&
      !isDeepStrictEqual(before.delegation, after.delegation) &&
      projectHarnesses(after.delegation)),
  };
  const events: BotEvent[] = [];
  if (Object.keys(changes).length > 0) events.push({ kind: 'changed', changes });
  const previousCommitments = new Map(before?.commitments.map((item) => [item.commitmentId, item]));
  for (const item of after.commitments) {
    const earlier = previousCommitments.get(item.commitmentId);
    // A child, watch or decision can change what a commitment shows without touching it.
    if (
      !before ||
      !earlier ||
      !isDeepStrictEqual(activityDetail(before, earlier), activityDetail(after, item))
    ) {
      events.push({ kind: 'activityChanged', row: activityRow(after, item) });
    }
  }
  const previousMessages = new Map(before?.conversation.map((message) => [message.id, message]));
  for (const message of after.conversation) {
    if (!isDeepStrictEqual(previousMessages.get(message.id), message)) {
      events.push({ kind: 'homeMessage', message });
    }
  }
  const previousDecisions = new Map(
    before?.decisions.map((item) => [item.id, decisionView(item, before.policyRevision)]),
  );
  for (const item of after.decisions) {
    const decision = decisionView(item, after.policyRevision);
    if (!isDeepStrictEqual(previousDecisions.get(item.id), decision))
      events.push({ kind: 'decisionChanged', decision });
  }
  if (
    before &&
    (!isDeepStrictEqual(before.outputs, after.outputs) ||
      !isDeepStrictEqual(before.delegation.workspaces, after.delegation.workspaces))
  ) {
    events.push({ kind: 'filesChanged', rows: projectFiles(after) });
  }
  // Internal commits still advance the cursor even when no snapshot fields change.
  return events.length ? events : [{ kind: 'changed', changes: {} }];
}

function findCommitment(bot: Readonly<BotRecord>, id: string): BotCommitment {
  const item = bot.commitments.find(({ commitmentId }) => commitmentId === id);
  if (!item) throw new BotMutationError('not-found', 'That Bot commitment does not exist.');
  return item;
}

/** What Bot sets for a commitment, if it names one, needs that to be open. */
function requireOpen(bot: BotRecord, commitmentId: string | undefined): void {
  if (commitmentId && !isOpenCommitment(findCommitment(bot, commitmentId)))
    throw new BotMutationError('refused', `${commitmentId} is no longer open.`);
}

/** The watch on a chat or Project for this commitment, or for none. One Bot had for none moves to the commitment. */
function chatWatchFor(draft: BotRecord, chat: string, commitmentId?: string): BotChatWatch {
  const watches = draft.chatWatches.filter((watch) => watch.chat === chat);
  const known =
    watches.find((watch) => watch.commitmentId === commitmentId) ??
    watches.find((watch) => !watch.commitmentId && !watch.handled);
  const watch = known ?? newChatWatch(chat);
  if (!known) draft.chatWatches.push(watch);
  if (commitmentId) watch.commitmentId = commitmentId;
  return watch;
}

/** The watch waits from now on for what comes next. */
function renewChatWatch(watch: BotChatWatch): void {
  watch.since = Date.now();
  delete watch.heard;
}

/** The commitment a user's control acts on, still open and as they last saw it. */
function findControllable(bot: BotRecord, id: string, revision: number): BotCommitment {
  const item = findCommitment(bot, id);
  checkRevision(revision, { revision: item.revision });
  if (!isOpenCommitment(item))
    throw new BotMutationError('refused', `That commitment is already ${item.status}.`);
  return item;
}

function findDecision(bot: BotRecord, id: string): BotDecision {
  const decision = bot.decisions.find((item) => item.id === id);
  if (!decision) throw new BotMutationError('not-found', 'That Bot decision does not exist.');
  return decision;
}

/** A model a child has not taken yet was checked against the old rules, so Bot has to ask again. */
function withdrawPendingModels(bot: BotRecord): void {
  for (const { child } of bot.intents) {
    if (!child?.pending) continue;
    child.settingsRevision += 1;
    if (child.pending.autonomy === child.autonomy) delete child.pending;
    else child.pending.settings = child.settings;
  }
}

function advancePolicyRevision(bot: BotRecord): void {
  bot.policyRevision += 1;
  stalePolicyDecisions(bot, Date.now());
}

/** Lets Bot work in a folder. That adds to the delegation, so nothing decided under it goes stale. */
function allowFolder(draft: BotRecord, folder: string): void {
  if (!draft.delegation.workspaces.includes(folder)) {
    draft.delegation.workspaces.push(folder);
    draft.delegation.revision += 1;
  }
  draft.removedWorkspaces = draft.removedWorkspaces.filter((path) => path !== folder);
  closeFolderCards(draft);
}

/** Takes back the question about each folder Bot may work in by now. */
function closeFolderCards(draft: BotRecord): void {
  const { workspaces, anyFolder } = draft.delegation;
  for (const decision of draft.decisions)
    if (
      decision.folder !== undefined &&
      (workspaces.includes(decision.folder) ||
        (anyFolder && !draft.removedWorkspaces.includes(decision.folder))) &&
      awaitsUser(decision, draft.policyRevision)
    )
      expireDecision(draft, decision);
}

function findIntent(bot: BotRecord, key: EffectKey): BotIntent | undefined {
  const intent = bot.intents.find((item) => item.actionId === key.actionId);
  if (intent && intent.fingerprint !== key.fingerprint) {
    throw new BotMutationError('refused', 'That Bot action already has a different input.');
  }
  return intent;
}

/** A background update. `about` is the child it speaks of, whose owner hears it in Home's place. */
export type NewInboxItem = Omit<BotInboxItem, 'id' | 'at' | 'to'> & { about?: string };

/**
 * What became of a message that carried a helper's news (tellOwner in childMessages.ts): what
 * arrived is done with, and what did not or may not have is Home's to hear.
 */
function settleOwnerNews(draft: BotRecord, intent: BotIntent): void {
  const news = newsIn(intent);
  const isCarried = ({ id, to }: BotInboxItem) => to !== undefined && news.includes(id);
  if (intent.state === 'delivered') draft.inbox = draft.inbox.filter((item) => !isCarried(item));
  else giveToHome(draft, isCarried);
}

/** The writer that has the files `child` would change: on its branch, or outside Git in its folder. */
export function writerOnFilesOf(
  bot: Readonly<BotRecord>,
  child: Pick<BotChildLaunch, 'kind' | 'workspace' | 'continues'>,
): BotChildLaunch | undefined {
  if (child.kind !== 'implement') return undefined;
  const branch = pushBranch(child);
  const { root } = child.workspace;
  const writers = bot.intents.flatMap((intent) =>
    intent.child?.kind === 'implement' && isActiveChildIntent(intent) ? [intent.child] : [],
  );
  return writers.find((writer) => {
    const theirs = writer.workspace.root;
    if (pushBranch(writer) !== branch) return false;
    if (branch !== undefined) return theirs === root;
    // A folder has no branch to leave behind, so it is free again once its writer's commitment ends.
    return (
      (pathWithin(root, theirs) || pathWithin(theirs, root)) &&
      isOpenCommitment(findCommitment(bot, writer.commitmentId))
    );
  });
}

/** The writer whose files `child` goes on with, once that one is done with the same job. */
function writerBefore(bot: Readonly<BotRecord>, child: BotChildLaunch): BotIntent | undefined {
  const writer = writerOnFilesOf(bot, child);
  if (writer?.commitmentId !== child.commitmentId || !isFree(bot.intents, writer.appSessionId))
    return undefined;
  return bot.intents.find((intent) => intent.child?.appSessionId === writer.appSessionId);
}

/** One agent has a job at a time, so nobody else answers for part of it. */
function requireFreeJob(bot: Readonly<BotRecord>, { commitmentId, owner }: BotChildLaunch): void {
  if (owner !== undefined) {
    const helped = activeChild(bot, owner);
    if (
      helped?.commitmentId !== commitmentId ||
      helped.kind !== 'implement' ||
      helped.owner !== undefined
    )
      throw new BotMutationError('refused', 'Only the agent that has a job starts helpers for it.');
    return;
  }
  const busy = childrenOf(bot, commitmentId).find(
    ({ child }) => child.owner === undefined && !isFree(bot.intents, child.appSessionId),
  )?.child;
  if (busy)
    throw new BotMutationError(
      'refused',
      `Child ${busy.appSessionId} (${busy.title}) has this commitment and is not done. Send it what is new with chat_message, or stop it with chat_stop before you start another.`,
    );
}

/** Ends the writer another one goes on from. A step it put off goes with it, since the files it was for change now. */
function takeOver(draft: BotRecord, previous: BotIntent, now: number): void {
  if (!previous.child) return;
  const { appSessionId: chat, commitmentId, title } = previous.child;
  const steps = decisionsOf(draft, chat).flatMap(({ putOff, command }) =>
    putOff && command !== undefined ? [command] : [],
  );
  stopChild(draft, previous, now);
  if (steps.length === 0) return;
  const text = `Another child went on in the files of ${chat} (${title}), so what still waited for the user there was withdrawn: ${steps.join('; ')}. Have the child that is now last there ask for it at the end, if it is still wanted.`;
  tellHome(draft, chat, text, now, commitmentId);
}

/** Two writers on the same files would overwrite each other's work. */
function requireOwnFiles(bot: Readonly<BotRecord>, child: BotChildLaunch): void {
  const other = writerOnFilesOf(bot, child);
  if (!other) return;
  const branch = pushBranch(child);
  const next = isFree(bot.intents, other.appSessionId)
    ? 'It is done, so stop it with chat_stop and start this again.'
    : 'Wait until it is done, or stop it with chat_stop first.';
  throw new BotMutationError(
    'refused',
    branch === undefined
      ? `Writer child ${other.appSessionId} already works in ${other.workspace.root}, and two would overwrite each other's files. ${next}`
      : `Writer child ${other.appSessionId} already owns branch ${branch}. ${next}`,
  );
}

function settlementState(
  draft: BotRecord,
  decision: BotDecision,
  by: DecisionSettlement['by'],
  choice: BotDecisionChoice,
): 'deferred' | 'approved' | 'settling' {
  if (decision.subject.kind === 'user-choice') {
    if (
      by !== 'user' ||
      choice.kind === 'approve' ||
      choice.kind === 'always' ||
      choice.kind === 'deny' ||
      (choice.kind === 'option' && !decision.subject.options.includes(choice.option))
    ) {
      throw new BotMutationError('invalid', 'Choose a listed option or write an answer.');
    }
    return choice.kind === 'later' ? 'deferred' : 'approved';
  }
  if (choice.kind === 'answer' || choice.kind === 'option') {
    throw new BotMutationError('invalid', 'Permission decisions require an approval or denial.');
  }
  const isApp = decision.subject.kind === 'app-use';
  if (choice.kind === 'always' && !isApp) {
    throw new BotMutationError('invalid', 'Only the use of an app can be allowed for good.');
  }
  if (by === 'rule' && (choice.kind !== 'approve' || isApp)) {
    throw new BotMutationError('invalid', 'Standing rules can only approve, and never app use.');
  }
  if (choice.kind === 'approve' || choice.kind === 'always') {
    if (decision.policyRevision !== draft.policyRevision)
      throw new BotMutationError('stale', 'Bot policy changed. Request the permission again.');
    // The user still talks to Home while Bot is paused, and the step its turn waits on belongs to
    // that. Of a yes to one it put off, Home would only hear once Bot is resumed.
    if (!holdsHome(decision) && isPaused(draft, decision.commitmentId))
      throw new BotMutationError('refused', 'This work is paused. Resume it, then approve.');
  }
  return choice.kind === 'later' ? 'deferred' : 'settling';
}

/** Names what one request does, so the ledger keeps a repeat from doing it again or to something else. */
function requestKey(
  requestId: string,
  ...input:
    | ['send', string]
    | ['steer', string, string]
    | ['settings', BotHomeSettingsCommand['changes']]
    | ['stop' | 'pause' | 'resume' | 'restart']
): EffectKey {
  return {
    actionId: `home_request:${requestId}`,
    fingerprint: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
  };
}

/** Stores the user's message for Home. The user is present, so nothing held waits for it. */
function queueUserMessage(
  draft: BotRecord,
  key: EffectKey,
  { messageId, text, at }: BotRecord['home']['queued'][number],
): void {
  draft.intents.push({ ...key, state: 'delivered', result: messageId });
  draft.home.queued.push({ messageId, text, at });
  addHomeMessage(draft, { kind: 'user', id: messageId, at, text, delivery: 'queued' });
  releaseHome(draft, 'all');
}

/** Makes `segment` Home, after one that ran on `previous`. Until a turn reaches it, it holds none of the conversation. */
function activateHomeSegment(
  draft: BotRecord,
  segment: BotHomeSegment,
  previous = draft.home.settings,
): void {
  const { home } = draft;
  endHomeSteps(draft, Date.now());
  draft.segments.push(segment);
  draft.handoffTo = segment.appSessionId;
  home.activeAppSessionId = segment.appSessionId;
  home.generation += 1;
  addDivider(draft, segment.appSessionId, previous);
}

/** Follows the files that moved from `old` to `folder`: grants, the user's refusals, children and what they made. */
function movePaths(draft: BotRecord, old: string, folder: string): void {
  const moved = (path: string) => movedPath(path, old, folder);
  const { delegation } = draft;
  if (delegation.workspaces.some((path) => pathWithin(old, path))) delegation.revision += 1;
  delegation.workspaces = delegation.workspaces.map(moved);
  draft.removedWorkspaces = draft.removedWorkspaces.map(moved);
  for (const { child } of draft.intents)
    if (child) {
      child.workspaceGrant = moved(child.workspaceGrant);
      child.workspace.root = moved(child.workspace.root);
      child.workspace.cwd = moved(child.workspace.cwd);
    }
  const refs = [
    ...draft.outputs.map(({ ref }) => ref),
    ...draft.commitments.flatMap(({ outputs }) => outputs),
  ];
  for (const ref of refs) if (ref.kind === 'workspace') ref.path = moved(ref.path);
}

/** Puts a fresh segment in place of one that can never take another turn. */
function renewActiveSegment(draft: BotRecord, segment: BotHomeSegment): void {
  const replaced = draft.home.activeAppSessionId;
  // One that never took a turn holds no conversation, so it leaves no history.
  if (draft.handoffTo === replaced) {
    draft.segments = draft.segments.filter(({ appSessionId }) => appSessionId !== replaced);
  }
  activateHomeSegment(draft, segment);
}

type HomeDeliveryOutcome = 'delivered' | 'held' | 'unknown';

function settleDelivery(
  draft: BotRecord,
  delivery: BotHomeDelivery,
  outcome: HomeDeliveryOutcome,
  retry?: { until: number; reason?: string },
): void {
  delete draft.delivery;
  if (outcome === 'held') {
    if (delivery.steered) return;
    endTurn(draft.home);
    if (retry) holdHome(draft, 'all', retry);
    return;
  }
  const messages = new Set(delivery.messageIds);
  const items = new Set(delivery.itemIds);
  const sentItems = draft.inbox.filter(({ id }) => items.has(id));
  draft.home.queued = draft.home.queued.filter(({ messageId }) => !messages.has(messageId));
  draft.inbox = draft.inbox.filter(({ id }) => !items.has(id));
  const taken = new Set(sentItems.map(({ key }) => key));
  draft.watches = draft.watches.filter(
    ({ state, watchId }) => state !== 'due' || !taken.has(reminderKey(watchId)),
  );
  markDelivery(draft, messages, outcome);
  if (outcome === 'unknown') {
    draft.unconfirmedItems.push(...sentItems);
    if (!delivery.steered) endTurn(draft.home);
    return;
  }
  if (delivery.steered && draft.home.busy) draft.home.answering = delivery.messageIds;
  if (draft.handoffTo === delivery.segment) delete draft.handoffTo;
  const lastMessage = delivery.messageIds.at(-1);
  if (lastMessage !== undefined) {
    draft.lastUserMessageId = lastMessage;
  }
}

const GO_ON =
  'Go on with what it had not finished. Check what it did first, and repeat nothing that was done.';

/** Has a Home that took over go on with a turn that was cut short, or with open work. */
function tellToCarryOn(draft: BotRecord, wasCutShort: boolean, why: string): void {
  if (!wasCutShort && !draft.commitments.some(isOpenCommitment)) return;
  const text = `${why} Carry on from the checkpoint.`;
  draft.inbox.push({ id: randomUUID(), source: 'home', text, at: Date.now() });
}

/** What a client is shown of a record that depends on state the record does not hold. BotRuntime provides it. */
interface BotProjections {
  projectFiles: (bot: Readonly<BotRecord>) => BotFileRow[];
  /** Customize as this delegation leaves it; undefined until the harnesses were read once. */
  projectHarnesses: (delegation: BotRecord['delegation']) => BotHarnessView | undefined;
}

export interface ChatWatchReason {
  reason: string;
  commitmentId?: string;
}

export interface ChatHandover {
  handled: boolean;
  commitmentId?: string;
}

/** Owns the committed record. Mutation callbacks run synchronously on an isolated draft. */
export class BotService {
  private tail = Promise.resolve();
  readonly projections: BotProjections = {
    projectFiles: () => [],
    projectHarnesses: () => undefined,
  };
  private readonly pendingQuotaReads = new Map<string, Promise<HarnessLimitRow | undefined>>();

  private constructor(
    private readonly store: BotStore,
    private readonly publish: (batch: BotBatch) => void,
    private bot: BotRecord,
    private readonly limits?: BotQuotaReader,
  ) {}

  static async open(
    historyDirectory: string,
    publish: (batch: BotBatch) => void,
    limits?: BotQuotaReader,
  ): Promise<BotService> {
    const store = new BotStore(historyDirectory);
    const saved = await store.load();
    const service = new BotService(store, publish, saved ?? newBotRecord(), limits);
    if (!saved) await service.commit(undefined, service.bot);
    return service;
  }

  snapshot(): BotSnapshot {
    const bot = this.bot;
    return structuredClone({
      ...snapshotFields(bot),
      ...(this.projections.projectHarnesses(bot.delegation) ?? { customize: [], quota: [] }),
      botId: bot.botId,
      seq: bot.seq,
      decisions: bot.decisions
        .map((decision) => decisionView(decision, bot.policyRevision))
        .filter((decision) => decision.awaitsUser),
      activity: activityRows(bot),
    });
  }

  /** Durable recovery data for sidecar callers. Use snapshot() at the bridge. */
  readRecord(): BotRecord {
    return structuredClone(this.bot);
  }

  /** Reads the committed record without copying it, for checks that run often. */
  peek<T>(read: (bot: Readonly<BotRecord>) => T): T {
    return read(this.bot);
  }

  /** Resolves once every accepted mutation is on disk, so a shutdown cuts none short. */
  async idle(): Promise<void> {
    let tail: Promise<void>;
    do {
      tail = this.tail;
      await tail;
    } while (tail !== this.tail);
  }

  /** `requireSaved` rechecks, once the draft is on disk, what may have changed while it was written. */
  private mutate<T>(
    apply: (draft: BotRecord) => T,
    requireSaved?: () => void,
  ): Promise<{ value: T; seq: number }> {
    const operation = this.tail.then(async () => {
      const before = this.bot;
      const draft = structuredClone(before);
      const value = apply(draft);
      recordStatusChanges(before, draft, Date.now());
      noteStandstills(draft, Date.now());
      if (!isDeepStrictEqual(before, draft)) await this.commit(before, draft, requireSaved);
      return { value: structuredClone(value), seq: this.bot.seq };
    });
    this.tail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async commit(
    before: BotRecord | undefined,
    draft: BotRecord,
    requireSaved?: () => void,
  ): Promise<void> {
    draft.seq += 1;
    const saved = await this.store.save(draft);
    let batch: BotBatch;
    try {
      requireSaved?.();
      // Projected only now: a snapshot returned during the write may have read newer usage or files.
      batch = botServerEventTable['bot.batch'].parse({
        type: 'bot.batch',
        botId: saved.botId,
        seq: saved.seq,
        events: commitEvents(before, saved, this.projections),
      });
    } catch (error) {
      // Nobody has read the draft yet, so the record it replaced goes back as if it was never saved.
      if (before) await this.store.save(before);
      throw error;
    }
    this.bot = saved;
    try {
      this.publish(batch);
    } catch (error) {
      // A transport failure cannot undo a committed action. Reconnect reads the committed snapshot.
      console.error('Could not publish Bot batch', batch.seq, error);
    }
  }

  async updateProfile(expectedRevision: number, changes: ProfileChanges): Promise<number> {
    const { name, appearance, personality } = changes;
    const { seq } = await this.mutate(({ profile }) => {
      checkRevision(expectedRevision, { revision: profile.revision });
      if (name === null) delete profile.name;
      else if (name !== undefined) profile.name = name;
      if (appearance === null) delete profile.appearance;
      else if (appearance !== undefined) profile.appearance = appearance;
      if (personality === null) delete profile.personality;
      else if (personality !== undefined) profile.personality = personality;
      profile.revision += 1;
    });
    return seq;
  }

  async updateInstructions(expectedRevision: number, text: string): Promise<number> {
    const { seq } = await this.mutate(({ instructions }) => {
      checkRevision(expectedRevision, { revision: instructions.revision, text: instructions.text });
      if (text.length > instructions.limit) {
        throw new BotMutationError(
          'invalid',
          `Instructions must be at most ${String(instructions.limit)} characters.`,
        );
      }
      instructions.text = text;
      instructions.revision += 1;
    });
    return seq;
  }

  /** The user's own edit of what Bot remembers. Home hears of it with its next turn, as of any setting. */
  async updateMemory(
    expectedRevision: number,
    edits: readonly { id?: string; text: string }[],
  ): Promise<number> {
    const { seq } = await this.mutate(({ memory }) => {
      checkRevision(expectedRevision, { revision: memory.revision });
      const items = editedMemory(memory, edits, Date.now());
      if (!items)
        throw new BotMutationError(
          'invalid',
          `Everything Bot remembers must fit in ${String(BOT_MEMORY_LIMIT)} characters.`,
        );
      if (new Set(items.map(({ id }) => id)).size !== items.length)
        throw new BotMutationError('invalid', 'Each memory must have a distinct ID.');
      memory.items = items;
      memory.revision += 1;
      memory.userRevision += 1;
    });
    return seq;
  }

  /** Home's own note. Returns its id. `requireCurrent` sees the memory it would change. */
  async remember(
    text: string,
    id: string | undefined,
    requireCurrent: (memory: BotRecord['memory']) => void,
  ): Promise<string> {
    const { value } = await this.mutate(({ memory }) => {
      requireCurrent(memory);
      return remember(memory, text, id, Date.now());
    });
    return value;
  }

  async forget(id: string, requireCurrent: (memory: BotRecord['memory']) => void): Promise<void> {
    await this.mutate(({ memory }) => {
      requireCurrent(memory);
      forget(memory, id);
    });
  }

  async updateDelegation(
    expectedRevision: number,
    delegation: BotDelegationUpdate,
  ): Promise<number> {
    const input = structuredClone(delegation);
    const { seq } = await this.mutate((draft) => {
      checkRevision(expectedRevision, { revision: draft.delegation.revision });
      requireHomeAccount(draft.home.settings, input);
      draft.removedWorkspaces = [
        ...new Set([...draft.removedWorkspaces, ...draft.delegation.workspaces]),
      ].filter((folder) => !input.workspaces.includes(folder));
      const { anyFolder } = draft.delegation;
      draft.delegation = {
        ...(anyFolder !== undefined && { anyFolder }),
        ...input,
        revision: expectedRevision + 1,
      };
      closeFolderCards(draft);
      // A quota hold was about the old line and grants.
      releaseHome(draft, 'updates');
      withdrawPendingModels(draft);
      advancePolicyRevision(draft);
    });
    return seq;
  }

  /** Adds a folder Bot may work in without asking, where the user sees it. */
  async allowFolder(folder: string, requireCurrent: () => void): Promise<void> {
    await this.mutate((draft) => {
      requireCurrent();
      allowFolder(draft, folder);
    });
  }

  async updateRules(expectedRevision: number, rules: RulesUpdate): Promise<number> {
    const items = rules.map((rule) => ({ ...rule, id: rule.id ?? randomUUID() }));
    const { seq } = await this.mutate((draft) => {
      checkRevision(expectedRevision, { revision: draft.rules.revision });
      if (new Set(items.map((rule) => rule.id)).size !== items.length) {
        throw new BotMutationError('invalid', 'Each standing rule must have a distinct ID.');
      }
      draft.rules = { items, revision: expectedRevision + 1 };
      advancePolicyRevision(draft);
    });
    return seq;
  }

  async saveCommitment(
    expectedRevision: number | undefined,
    commitment: Omit<BotCommitment, 'revision'>,
    requireCurrent?: () => void,
  ): Promise<number> {
    const saved = { ...structuredClone(commitment), revision: 0 };
    const { seq } = await this.mutate((draft) => {
      requireCurrent?.();
      const { commitments } = draft;
      const index = commitments.findIndex((item) => item.commitmentId === saved.commitmentId);
      const current = index === -1 ? undefined : commitments.at(index);
      if (saved.status === 'verified' && current?.status !== 'verified')
        throw new BotMutationError('refused', 'Use item_finish to verify a Bot commitment.');
      if (current !== undefined) {
        if (expectedRevision === undefined) {
          throw new BotMutationError('stale', 'That Bot commitment already exists.', {
            revision: current.revision,
          });
        }
        checkRevision(expectedRevision, { revision: current.revision });
        saved.revision = current.revision + 1;
        commitments[index] = saved;
      } else {
        if (expectedRevision !== undefined) {
          throw new BotMutationError('not-found', 'That Bot commitment does not exist.');
        }
        commitments.push(saved);
      }
      if (!isOpenCommitment(saved)) endCommitmentWatches(draft, saved.commitmentId);
    });
    return seq;
  }

  async applyFinish<T>(
    id: string,
    revision: number,
    apply: (draft: BotRecord, item: BotCommitment) => T,
  ): Promise<T> {
    const { value } = await this.mutate((draft) => {
      const item = findCommitment(draft, id);
      if (item.status !== 'verified') checkRevision(revision, item);
      const result = apply(draft, item);
      if (item.status === 'verified') endCommitmentWatches(draft, id);
      return result;
    });
    return value;
  }

  async reserveEffect(
    key: EffectKey,
    destination?: BotIntent['destination'],
    requireCurrent?: () => void,
    artifactOrigin?: ArtifactOrigin,
  ): Promise<{ intent: BotIntent; created: boolean }> {
    const intent: BotIntent = {
      actionId: key.actionId,
      fingerprint: key.fingerprint,
      state: 'queued',
      ...(destination !== undefined && { destination: structuredClone(destination) }),
      ...(artifactOrigin !== undefined && { artifactOrigin: structuredClone(artifactOrigin) }),
    };
    const { value } = await this.mutate((draft) => {
      requireCurrent?.();
      const existing = findIntent(draft, intent);
      if (existing && existing.state !== 'not-delivered')
        return { intent: existing, created: false };
      // One that surely did not arrive may be tried again, as the latest there is.
      draft.intents = [...draft.intents.filter((item) => item !== existing), intent];
      return { intent, created: true };
    });
    return value;
  }

  reserveChild(
    key: EffectKey,
    child: BotChildLaunch,
    requireCurrent: () => void,
  ): Promise<BotIntent>;
  reserveChild(
    key: EffectKey,
    child: BotChildLaunch,
    requireCurrent: () => void,
    admission: 'admit',
  ): Promise<ChildReservation>;
  async reserveChild(
    key: EffectKey,
    child: BotChildLaunch,
    requireCurrent: () => void,
    admission?: 'admit',
  ): Promise<ChildReservation> {
    const { login } = child.settings;
    const reading = admission
      ? admissionSampleFromLimitRow(await this.readQuota(login, child.pool), child.pool)
      : undefined;
    const { value } = await this.mutate((draft) => {
      requireCurrent();
      const existing = findIntent(draft, key);
      if (existing) return existing;
      const previous = writerBefore(draft, child);
      if (!previous) requireOwnFiles(draft, child);
      const userStopped = unreleasedUserStop(draft, child);
      if (userStopped) throw new UserStopError(userStopped);
      requireFreeJob(draft, child);
      const commitment = draft.commitments.find((item) => item.commitmentId === child.commitmentId);
      if (
        !commitment ||
        draft.paused ||
        !takesChildren(commitment.status) ||
        child.policyRevision !== draft.policyRevision
      ) {
        throw new BotMutationError(
          'stale',
          'The commitment or delegation policy changed. Check it before starting a child.',
        );
      }
      if (reading) {
        const outcome = consumeAdmission(draft, loginKey(login), reading);
        if (outcome !== 'admitted') return outcome;
      }
      if (previous) takeOver(draft, previous, Date.now());
      const intent: BotIntent = { ...key, state: 'queued', child: structuredClone(child) };
      draft.intents.push(intent);
      // The agent it helps may have been set lower while a route was found.
      const owner = ownerOf(draft, child.appSessionId);
      if (owner) lowerHelpers(draft, owner);
      commitment.criteriaFrozenAt ??= commitment.revision;
      if (commitment.status === 'ready') {
        commitment.status = 'running';
        commitment.preview = 'An agent is starting.';
        commitment.changedAt = Date.now();
        commitment.revision += 1;
      }
      return intent;
    }, requireCurrent);
    return value;
  }

  /** Changes what Bot keeps of a child's settings. A stopped child keeps what it had. */
  async updateChildSettings(
    chat: string,
    change: (child: BotChildLaunch) => void,
    requireSaved?: () => void,
  ): Promise<void> {
    await this.mutate((draft) => {
      const child = activeChild(draft, chat);
      if (!child) return;
      change(child);
      lowerHelpers(draft, child);
      if (!isHeldByUser(draft, child)) return;
      const helpers = helpersOf(draft, chat).map((helper) => helper.child.appSessionId);
      for (const held of [chat, ...helpers]) askUserInstead(draft, held, Date.now());
    }, requireSaved);
  }

  /** Gives Home the news of helpers that could not be sent to the agent they help. */
  async giveNewsToHome(news: readonly string[]): Promise<void> {
    await this.mutate((draft) => {
      giveToHome(draft, ({ id }) => news.includes(id));
    });
  }

  /** Stops a child and its helpers, and returns their chats for the caller to close. */
  async cancelChild(
    appSessionId: string,
    requireCurrent?: () => void,
    by?: 'owner',
  ): Promise<{ delivery: BotIntent['state']; chats: string[] }> {
    const { value } = await this.mutate((draft) => {
      requireCurrent?.();
      const now = Date.now();
      const intent = draft.intents.find(({ child }) => child?.appSessionId === appSessionId);
      if (!intent?.child) {
        throw new BotMutationError('not-found', 'Choose an owned child from chat_list.');
      }
      const chats = stopChild(draft, intent, now);
      const { commitmentId, title } = intent.child;
      if (chats.length > 0 && by !== 'owner' && ownerOf(draft, appSessionId)) {
        const text = `Bot stopped your helper ${appSessionId} (${title}). Go on without it.`;
        tellHome(draft, appSessionId, text, now, commitmentId, appSessionId);
      }
      return { delivery: intent.state, chats };
    });
    return value;
  }

  /** Ends each child an update left with old tools. Home hears where its work is, to go on from there. */
  async retireChildren(): Promise<void> {
    const isOutdated = (intent: BotIntent) =>
      intent.child !== undefined && isActiveChildIntent(intent) && !hasCurrentTools(intent.child);
    if (!this.peek(({ intents, lineup }) => lineup !== undefined || intents.some(isOutdated)))
      return;
    await this.mutate((draft) => {
      const now = Date.now();
      const { lineup = [] } = draft;
      delete draft.lineup;
      if (lineup.length > 0) {
        const titles = lineup
          .map(({ input }) => `${input.title} (${input.commitmentId})`)
          .join(', ');
        const text = `DROIDEX was updated, and agents no longer wait in a line. Not started: ${titles}. Start what is still wanted with chat_start.`;
        tellHome(draft, 'lineup', text, now);
      }
      // Read before the first stop, which ends the watches of helpers too.
      const watched = new Set(
        draft.watches.flatMap((watch) =>
          watch.kind === 'pr' && watch.state === 'active' ? [watch.chat] : [],
        ),
      );
      for (const intent of draft.intents.filter(isOutdated)) {
        if (!intent.child) continue;
        const {
          appSessionId: chat,
          commitmentId,
          continues,
          kind,
          title,
          workspace,
        } = intent.child;
        // Home heard all it had to say, and nobody follows its pull request.
        const isOver = isFree(draft.intents, chat) && !watched.has(chat);
        stopChild(draft, intent, now);
        if (isOver) continue;
        const changed =
          'branch' in workspace
            ? `Its work is on ${continues ?? workspace.branch}, which another child can continue, and what it did not push is in ${workspace.cwd}.`
            : `What it changed is in ${workspace.cwd}.`;
        const left = kind === 'implement' ? ` ${changed}` : '';
        const text = `DROIDEX was updated, so child ${chat} (${title}) was closed before it finished.${left}`;
        tellHome(draft, chat, text, now, commitmentId, chat);
      }
    });
  }

  /** The user's own stop. Whoever started it is told not to undo it. Returns the chats still to be closed. */
  async stopChildByUser(chat: string, epoch: number): Promise<{ value: string[]; seq: number }> {
    return this.mutate((draft) => {
      const intent = draft.intents.find(({ child }) => child?.appSessionId === chat);
      if (!intent?.child) throw new BotMutationError('not-found', 'That Bot child does not exist.');
      if (intent.child.epoch !== epoch) {
        throw new BotMutationError('stale', 'That child has changed. Read it and retry.', {
          epoch: intent.child.epoch,
        });
      }
      if (!isActiveChildIntent(intent))
        throw new BotMutationError('refused', 'That child is not running.');
      const now = Date.now();
      const { commitmentId, title } = intent.child;
      const chats = stopChild(draft, intent, now);
      intent.child.stoppedByUser = true;
      const text = intent.child.owner
        ? `The user stopped your helper ${chat} (${title}). Go on without it, and start none in its place.`
        : `The user stopped child ${chat} (${title}). Do not start a replacement unless they ask for one; chat_start then has them allow it.`;
      tellHome(draft, chat, text, now, commitmentId, chat);
      return chats;
    });
  }

  pauseCommitment(id: string, revision: number): Promise<number> {
    return this.controlCommitment(id, revision, (draft, item, now) => {
      if (item.status === 'paused')
        throw new BotMutationError('refused', 'That commitment is already paused.');
      pauseCommitment(draft, item, now);
    }).then(({ seq }) => seq);
  }

  resumeCommitment(id: string, revision: number): Promise<number> {
    return this.controlCommitment(id, revision, (draft, item, now) => {
      if (item.status !== 'paused')
        throw new BotMutationError('refused', 'That commitment is not paused.');
      resumeCommitment(draft, item, now);
    }).then(({ seq }) => seq);
  }

  /** Returns the chats whose bindings ended, for the caller to close. Home passes `requireHome`. */
  cancelCommitment(
    id: string,
    revision: number,
    requireHome?: () => void,
  ): Promise<{ value: string[]; seq: number }> {
    const cancel = (draft: BotRecord, item: BotCommitment, now: number) => {
      requireHome?.();
      return cancelCommitment(draft, item, now, requireHome !== undefined);
    };
    return this.controlCommitment(id, revision, cancel, requireHome);
  }

  /**
   * The user's words about one commitment, which reach Home as a message of
   * theirs. A repeat succeeds however the commitment has changed since.
   */
  async steerCommitment(
    id: string,
    revision: number,
    text: string,
    requestId: string = randomUUID(),
  ): Promise<number> {
    const key = requestKey(requestId, 'steer', id, text);
    const { seq } = await this.mutate((draft) => {
      if (findIntent(draft, key)) return;
      const { title } = findControllable(draft, id, revision);
      const at = Date.now();
      const said = `About "${title}" (${id}): ${text}`;
      queueUserMessage(draft, key, { messageId: requestId, text: said, at });
      showEvent(draft, { commitmentId: id, at, kind: 'message', text }, 'You sent a message.');
    });
    return seq;
  }

  private controlCommitment<T>(
    id: string,
    revision: number,
    apply: (draft: BotRecord, item: BotCommitment, now: number) => T,
    requireSaved?: () => void,
  ): Promise<{ value: T; seq: number }> {
    return this.mutate(
      (draft) => apply(draft, findControllable(draft, id, revision), Date.now()),
      requireSaved,
    );
  }

  /**
   * Pauses or resumes all of Bot's own work. The user's messages still reach
   * Home. A repeat never undoes what the user chose since.
   */
  async setPaused(paused: boolean, requestId: string = randomUUID()): Promise<number> {
    const key = requestKey(requestId, paused ? 'pause' : 'resume');
    const { seq } = await this.mutate((draft) => {
      if (findIntent(draft, key)) return;
      draft.intents.push({ ...key, state: 'delivered' });
      if (draft.paused === paused) return;
      const now = Date.now();
      draft.paused = paused;
      if (paused) voidApprovals(draft, now);
      else if (draft.commitments.some(isOpenCommitment)) {
        tellHome(draft, 'bot', 'The user resumed you. Carry on with your open commitments.', now);
      }
    });
    return seq;
  }

  /**
   * Puts a message or fix last as it is handed over, since one recorded earlier can reach the child
   * later, and notes whether a turn of its own takes it or the running one, which no transcript shows.
   */
  async startHandover(actionId: string, to: 'turn' | 'steer'): Promise<void> {
    await this.mutate((draft) => {
      const intent = draft.intents.find((item) => item.actionId === actionId);
      if (!intent) return;
      intent.destination = Object.assign({}, intent.destination, { steered: to === 'steer' });
      draft.intents = [...draft.intents.filter((item) => item !== intent), intent];
    });
  }

  /** `event`, from when it was handed over, joins the timeline once delivered, and `preview` the row. */
  async recordEffect(
    key: EffectKey,
    expectedState: 'queued' | 'unknown',
    state: Exclude<BotIntent['state'], 'queued'>,
    result?: BotIntent['result'],
    event?: BotTimelineEvent & { preview: string },
  ): Promise<BotIntent> {
    const input = { ...key, result: structuredClone(result) };
    const { value } = await this.mutate((draft) => {
      const intent = findIntent(draft, input);
      if (!intent) throw new BotMutationError('not-found', 'That Bot action has no saved intent.');
      if (intent.state === state && isDeepStrictEqual(intent.result, input.result)) return intent;
      if (intent.state !== expectedState || (expectedState === 'unknown' && state === 'unknown')) {
        throw new BotMutationError('stale', 'That Bot action already has a different receipt.');
      }
      intent.state = state;
      if (input.result === undefined) delete intent.result;
      else intent.result = input.result;
      if (event && state === 'delivered') {
        const { preview, ...shown } = event;
        showEvent(draft, shown, preview);
      }
      if (state === 'unknown' && intent.child) {
        const { appSessionId, commitmentId } = intent.child;
        const at = Date.now();
        const item = {
          id: randomUUID(),
          at,
          source: 'child' as const,
          commitmentId,
          text: `Delivery of the first brief to child ${appSessionId} could not be confirmed (delivery: unknown), so it was not resent. Inspect its reserved assignment and branch with chat_read, wait for a report if it started, or stop it with chat_stop before starting a replacement.`,
        };
        queueForHome(draft, item, at, appSessionId);
      }
      settleOwnerNews(draft, intent);
      return intent;
    });
    return value;
  }

  async recordChildArtifact(
    key: EffectKey,
    output: Omit<BotOutput, 'createdAt'>,
    requireCurrent?: () => void,
  ): Promise<void> {
    const { ref } = output;
    await this.mutate((draft) => {
      requireCurrent?.();
      const intent = findIntent(draft, key);
      if (!intent) throw new Error('The Bot artifact has no saved destination.');
      if (intent.state === 'delivered' && isDeepStrictEqual(intent.result, ref)) return;
      if (intent.state !== 'queued')
        throw new Error('The Bot artifact already has another receipt.');
      intent.state = 'delivered';
      intent.result = ref;
      recordOutput(draft, { ...structuredClone(output), createdAt: Date.now() });
    });
  }

  async admit(
    login: BotLogin,
    input?: BotAdmissionSample | { pool?: BotDroidPool },
    requireCurrent?: () => void,
  ): Promise<BotAdmissionOutcome> {
    const key = loginKey(login);
    if (input !== undefined && 'kind' in input) {
      return this.commitAdmission(key, structuredClone(input), requireCurrent);
    }
    if (this.bot.paused) return 'paused';
    const pool = input?.pool ?? 'standard';
    const row = await this.readQuota(login, pool);
    return this.commitAdmission(key, admissionSampleFromLimitRow(row, pool), requireCurrent);
  }

  private async commitAdmission(
    key: string,
    reading: BotAdmissionSample,
    requireCurrent?: () => void,
  ): Promise<BotAdmissionOutcome> {
    const { value } = await this.mutate((draft) => {
      requireCurrent?.();
      return consumeAdmission(draft, key, reading);
    });
    return value;
  }

  /**
   * Whether this login surely cannot serve a turn on this model pool now. The
   * user's quota line does not count, since their own messages pass it, and an
   * unreadable quota proves nothing.
   */
  async isExhausted(login: BotLogin, pool: BotDroidPool): Promise<boolean> {
    const row = await this.readQuota(login, pool);
    const { extraUsage } = this.bot.delegation;
    const outcome = checkAdmission(
      { quotaShare: 100, unmetered: true, extraUsage },
      admissionSampleFromLimitRow(row, pool),
      undefined,
      Date.now(),
    );
    return outcome === 'at-line' || outcome === 'extra-usage';
  }

  /** This login's limits as admission would read them now; undefined when nothing reports them. */
  async readQuota(
    login: BotLogin,
    pool: BotDroidPool | 'both' = 'standard',
  ): Promise<HarnessLimitRow | undefined> {
    if (!this.limits) return undefined;
    const cached = await this.readQuotaRow(login, false);
    const admittedAt = this.bot.admission.admittedAt[loginKey(login)];
    const now = Date.now();
    const pools: BotDroidPool[] = pool === 'both' ? ['standard', 'core'] : [pool];
    const needsRefresh = pools.some((pool) => {
      const sample = admissionSampleFromLimitRow(cached, pool);
      if (sample.kind === 'metered' && !isFresh(sample, now)) return true;
      return checkAdmission(this.bot.delegation, sample, admittedAt, now) === 'stale';
    });
    return needsRefresh ? this.readQuotaRow(login, true) : cached;
  }

  // Coalesce provider reads, not pool checks. The same row carries both Droid pools.
  private readQuotaRow(login: BotLogin, immediate: boolean): Promise<HarnessLimitRow | undefined> {
    const key = `${loginKey(login)}:${immediate ? 'refresh' : 'cached'}`;
    const active = this.pendingQuotaReads.get(key);
    if (active) return active;
    const profile = login.provider === 'droid' ? (login.droidProfile ?? 'main') : undefined;
    const reading = (async () => {
      const result = await this.limits?.read(login.provider, {
        ...(immediate ? { immediate: true } : {}),
        ...(profile ? { profile } : {}),
      });
      return result?.harnesses.find((row) =>
        login.provider === 'droid'
          ? row.harness === 'droid' && row.profile === profile
          : row.harness === login.provider,
      );
    })().finally(() => {
      if (this.pendingQuotaReads.get(key) === reading) this.pendingQuotaReads.delete(key);
    });
    this.pendingQuotaReads.set(key, reading);
    return reading;
  }

  async openDecision(
    input: Pick<
      BotDecision,
      | 'id'
      | 'commitmentId'
      | 'subject'
      | 'gate'
      | 'bindingEpoch'
      | 'command'
      | 'criteriaChange'
      | 'replaces'
      | 'folder'
      | 'forHome'
    >,
    requireCurrent?: () => void,
    /** What Home hears of it. It goes with the decision, should that end before Home has read this. */
    notice?: (decision: BotDecision) => string,
  ): Promise<BotDecision> {
    const {
      id,
      commitmentId,
      subject,
      gate,
      bindingEpoch,
      command,
      criteriaChange,
      replaces,
      folder,
      forHome,
    } = structuredClone(input);
    const { value } = await this.mutate((draft) => {
      requireCurrent?.();
      const existing = draft.decisions.find(
        (item) =>
          item.id === id ||
          // One unanswered question about a stopped child or a folder is enough, whichever message led to it.
          (awaitsUser(item, draft.policyRevision) &&
            ((replaces !== undefined && item.replaces === replaces) ||
              (folder !== undefined &&
                item.folder === folder &&
                item.commitmentId === commitmentId))),
      );
      if (existing) {
        if (
          requireCurrent &&
          existing.commitmentId === commitmentId &&
          existing.bindingEpoch === bindingEpoch &&
          existing.gate === gate &&
          existing.criteriaChange === criteriaChange &&
          isDeepStrictEqual(existing.subject, subject)
        )
          return existing;
        throw new BotMutationError('refused', 'That Bot decision already exists.');
      }
      if (commitmentId !== undefined && !isOpenCommitment(findCommitment(draft, commitmentId)))
        throw new BotMutationError('refused', 'That Bot commitment is already closed.');
      const child = 'chat' in subject ? activeChild(draft, subject.chat) : undefined;
      const decision: BotDecision = {
        id,
        ...(commitmentId !== undefined && { commitmentId }),
        subject,
        ...(gate !== undefined && { gate }),
        ...(bindingEpoch !== undefined && { bindingEpoch }),
        ...(command !== undefined && { command }),
        ...(criteriaChange && { criteriaChange }),
        ...(replaces !== undefined && { replaces }),
        ...(folder !== undefined && { folder }),
        // The user may have set its level since it asked.
        ...(forHome && child && !isHeldByUser(draft, child) && { forHome }),
        revision: 0,
        state: 'open',
        createdAt: Date.now(),
        policyRevision: draft.policyRevision,
      };
      // Asked again, the same step has one card.
      if (command !== undefined && 'chat' in subject)
        for (const older of decisionsOf(draft, subject.chat))
          if (older.putOff && older.command === command) expireDecision(draft, older);
      draft.decisions.push(decision);
      if (notice) {
        const item: BotInboxItem = {
          id: randomUUID(),
          at: decision.createdAt,
          source: 'decision',
          ...(commitmentId !== undefined && { commitmentId }),
          key: asksKey(id),
          text: notice(decision),
        };
        queueForHome(draft, item, decision.createdAt + COALESCE_MS);
      }
      refreshBlockers(draft, decision.createdAt);
      return decision;
    });
    return value;
  }

  async beginDecisionSettlement(
    id: string,
    revision: number,
    authority: Pick<DecisionSettlement, 'by' | 'eventId'>,
    choice: BotDecisionChoice,
  ): Promise<{ decision: BotDecision; started: boolean }> {
    const { by, eventId } = authority;
    const selected = structuredClone(choice);
    const { value } = await this.mutate((draft) => {
      const decision = findDecision(draft, id);
      if (decision.settlement?.eventId === eventId) {
        if (
          by === decision.settlement.by &&
          isDeepStrictEqual(selected, decision.settlement.choice)
        ) {
          return { decision, started: false };
        }
        throw new BotMutationError(
          'refused',
          'That decision event already recorded a different choice.',
        );
      }
      checkRevision(revision, { revision: decision.revision });
      if (
        decision.state !== 'open' &&
        decision.state !== 'deferred' &&
        decision.state !== 'stale'
      ) {
        throw new BotMutationError('refused', 'That Bot decision can no longer be answered.');
      }
      const state = settlementState(draft, decision, by, selected);
      decision.settlement = { by, eventId, choice: selected, at: Date.now() };
      decision.revision += 1;
      if (decision.state === 'stale') {
        // Policy invalidation cannot revive a deferred permission or imply callback loss.
        if (state === 'deferred' && decision.policyRevision !== draft.policyRevision) {
          return { decision, started: true };
        }
        if (
          decision.subject.kind === 'native-permission' &&
          decision.policyRevision === draft.policyRevision
        ) {
          decision.callbackGone = true;
        }
      }
      decision.state = state;
      const chosen = selected.kind === 'option' ? selected.option : undefined;
      if (decision.folder && (chosen === ALLOW_FOLDER || chosen === ALLOW_ANY_FOLDER)) {
        if (chosen === ALLOW_ANY_FOLDER) draft.delegation.anyFolder = true;
        allowFolder(draft, decision.folder);
      }
      answerReachesHome(draft, decision, decision.settlement.at);
      refreshBlockers(draft, decision.settlement.at);
      return { decision, started: true };
    });
    return value;
  }

  /**
   * Records what settling did, as answering the request in place told it
   * (decisions.ts CallbackOutcome and finishSettlement).
   */
  async finishDecisionSettlement(
    id: string,
    revision: number,
    eventId: string,
    callback: CallbackOutcome | MergeOutcome,
  ): Promise<BotDecision> {
    const { value } = await this.mutate((draft) => {
      const decision = findDecision(draft, id);
      checkRevision(revision, { revision: decision.revision });
      if (decision.state !== 'settling' || decision.settlement?.eventId !== eventId) {
        throw new BotMutationError('stale', 'That Bot settlement is no longer current.', {
          revision: decision.revision,
        });
      }
      if (callback === 'settled' && decision.callbackGone) {
        throw new BotMutationError('refused', 'The native approval callback is gone.');
      }
      const now = Date.now();
      finishSettlement(draft, decision, callback, now);
      refreshBlockers(draft, now);
      return decision;
    });
    return value;
  }

  /** Takes a decision from the user that needs no answer any more. False once they have settled it. */
  async withdrawDecision(decisionId: string): Promise<boolean> {
    const { value } = await this.mutate((draft) => {
      const decision = draft.decisions.find(({ id }) => id === decisionId);
      if (decision?.state !== 'open' && decision?.state !== 'deferred') return false;
      expireDecision(draft, decision);
      refreshBlockers(draft, Date.now());
      return true;
    });
    return value;
  }

  /** Lets a chat go on without the user's answer to its step (decisions.ts putOff). */
  async putOff(decisionId: string, by: PutOffBy): Promise<boolean> {
    const { value } = await this.mutate((draft) => {
      const decision = draft.decisions.find(({ id }) => id === decisionId);
      if (!decision || !putOff(draft, decision, by, Date.now())) return false;
      refreshBlockers(draft, Date.now());
      return true;
    });
    return value;
  }

  /** A request that ended before the user answered it here, or that they answered in Settings (decisions.ts endRequest). */
  async requestGone(decisionId: string, inSettings?: AppAnswer): Promise<void> {
    await this.mutate((draft) => {
      const decision = draft.decisions.find(({ id }) => id === decisionId);
      if (!decision) return;
      const now = Date.now();
      endRequest(draft, decision, now, inSettings);
      refreshBlockers(draft, now);
    });
  }

  /** Spends a child's grant for this exact command; false when none is still eligible. */
  async spendGrant(chat: string, command: string): Promise<boolean> {
    const { value } = await this.mutate((draft) => spendGrant(draft, chat, command, Date.now()));
    return value;
  }

  /** At boot, before anything dispatches: settles what the last run left mid-decision. */
  async recoverDecisions(runId: number): Promise<void> {
    await this.mutate((draft) => {
      recoverDecisions(draft, Date.now(), runId);
    });
  }

  /** Makes a new segment Home's active one before its session exists, so its id survives a crash. */
  async startHomeSegment(
    segment: BotHomeSegment,
    settings: NonNullable<BotRecord['home']['settings']>,
  ): Promise<void> {
    const input = structuredClone({ segment, settings });
    await this.mutate((draft) => {
      // The harness the user is choosing right now becomes Home instead of this default.
      if (homeChanging(draft.home)) return;
      if (draft.home.activeAppSessionId !== undefined) {
        throw new BotMutationError('refused', 'Home already has an active segment.');
      }
      requireHomeAccount(input.settings, draft.delegation);
      draft.segments.push(input.segment);
      draft.home.activeAppSessionId = input.segment.appSessionId;
      draft.home.settings = input.settings;
      addDivider(draft, input.segment.appSessionId);
    });
  }

  /**
   * Records a Home settings request and how each field stands before any of it
   * is applied. False when it was already recorded, so a repeat starts nothing.
   */
  async startHomeRequest(
    command: BotHomeSettingsCommand,
    fields: HomeRequestFields,
    switchTo?: BotHomeSettings,
  ): Promise<boolean> {
    const { requestId, changes, interrupt = false } = command;
    const input = structuredClone({ requestId, changes, fields });
    const { value } = await this.mutate((draft) => {
      const key = admitHomeRequest(draft, command);
      if (!key) return false;
      const { home } = draft;
      draft.intents.push({ ...key, state: 'delivered' });
      home.request = input;
      if (switchTo) home.switching = { target: structuredClone(switchTo), interrupt };
      return true;
    });
    return value;
  }

  /** The active segment took the change in place. */
  async confirmHomeSettings(requestId: string, settings: BotHomeSettings): Promise<void> {
    await this.mutate((draft) => {
      const { home } = draft;
      const previous = home.settings;
      settleHomeFields(home, requestId, { state: 'applied' });
      home.settings = structuredClone(settings);
      home.settingsRevision += 1;
      if (previous?.modelId !== settings.modelId && home.activeAppSessionId)
        addDivider(draft, home.activeAppSessionId, previous);
      // A quota hold was about the old model's pool.
      releaseHome(draft, 'updates');
    });
  }

  /**
   * The change failed: Home keeps its settings, and its segment too unless that
   * could not be put back on them, when `replacement` takes its place.
   */
  async rejectHomeSettings(
    requestId: string,
    reason: string,
    replacement?: BotHomeSegment,
  ): Promise<void> {
    const input = structuredClone(replacement);
    await this.mutate((draft) => {
      settleHomeFields(draft.home, requestId, { state: 'rejected', reason });
      if (input) renewActiveSegment(draft, input);
    });
  }

  /**
   * Moves Home to an open candidate in one write: before it the old segment is
   * Home, after it the candidate is. `requireCurrent` checks what only the
   * running sidecar knows, before the write and again before it takes effect.
   */
  async commitHomeSwitch(
    change: {
      requestId: string;
      replaces?: string;
      segment: BotHomeSegment;
      settings: BotHomeSettings;
      interrupted: boolean;
    },
    requireCurrent: () => void,
  ): Promise<void> {
    const { requestId, replaces, segment, settings, interrupted } = structuredClone(change);
    await this.mutate((draft) => {
      requireCurrent();
      const { home } = draft;
      if (home.activeAppSessionId !== replaces || home.busy || draft.delivery) {
        throw new BotMutationError('stale', 'Home changed while the new one was opening.');
      }
      const previous = home.settings;
      settleHomeFields(home, requestId, { state: 'applied' });
      home.settings = settings;
      home.settingsRevision += 1;
      activateHomeSegment(draft, segment, previous);
      // The old Home's holds were about its own runtime and quota.
      releaseHome(draft, 'all');
      releaseHome(draft, 'updates');
      if (replaces !== undefined)
        tellToCarryOn(draft, interrupted, 'The user moved you to another harness or account.');
    }, requireCurrent);
  }

  /**
   * Puts a fresh segment on the same settings in Home's place, whatever the old
   * one was at. `arrived` says what became of the delivery that was in flight.
   * Returns the segment it replaced, and nothing for a repeat.
   */
  async restartHome(
    requestId: string,
    segmentOn: (login: BotLogin) => BotHomeSegment,
    canRestart: () => boolean,
    arrived?: { deliveryId: string; outcome: HomeDeliveryOutcome },
  ): Promise<string | undefined> {
    const key = requestKey(requestId, 'restart');
    const { value } = await this.mutate((draft) => {
      if (findIntent(draft, key)) return undefined;
      const { home, delivery } = draft;
      if (!canRestart())
        throw new BotMutationError('refused', 'It is moving to other settings. Try again after.');
      draft.intents.push({ ...key, state: 'delivered' });
      if (delivery) {
        const isKnown = delivery.deliveryId === arrived?.deliveryId;
        settleDelivery(draft, delivery, isKnown ? arrived.outcome : 'unknown');
      }
      const { busy, settings, activeAppSessionId: replaced } = home;
      // Not `endTurn`: the turn that carries on still owes its answer.
      home.busy = false;
      recoverProposalReading(draft);
      releaseHome(draft, 'all');
      releaseHome(draft, 'updates');
      if (!settings || replaced === undefined) return undefined;
      const segment = segmentOn(settings.login);
      renewActiveSegment(draft, segment);
      const notice = {
        kind: 'notice',
        id: randomUUID(),
        at: Date.now(),
        text: 'Restarted',
      } as const;
      addHomeMessage(draft, { ...notice, segment: segment.appSessionId });
      tellToCarryOn(draft, busy, 'The user restarted you.');
      return replaced;
    });
    return value;
  }

  /** Replaces a closed segment that can never open again, unless Home has moved on or is taking a turn. */
  async renewHomeSegment(replaces: string, segment: BotHomeSegment): Promise<void> {
    const input = structuredClone(segment);
    await this.mutate((draft) => {
      if (draft.home.activeAppSessionId !== replaces || draft.home.busy || draft.delivery) return;
      renewActiveSegment(draft, input);
    });
  }

  /**
   * Home works in `folder` from now on, where the files of its old one were
   * moved, and every path Bot keeps inside that one follows. `replacement` takes
   * the place of a segment opened in the old one.
   */
  async placeHome(folder: string, replacement?: BotHomeSegment): Promise<void> {
    const input = structuredClone(replacement);
    await this.mutate((draft) => {
      const { homeFolder: old } = draft;
      draft.homeFolder = folder;
      if (old !== undefined) movePaths(draft, old, folder);
      if (input) renewActiveSegment(draft, input);
    });
  }

  /**
   * Stores a message of the user's once per request, under the request's id, by
   * which the window that sent it knows it. A repeat names the first and is not new.
   */
  async queueHomeMessage(
    text: string,
    messageId: string = randomUUID(),
    task?: Omit<BotHandedTask, 'messageId' | 'brief'> & { brief: string | undefined },
  ): Promise<{ messageId: string; isNew: boolean }> {
    const key = requestKey(messageId, 'send', text);
    const { value } = await this.mutate((draft) => {
      const sent = findIntent(draft, key)?.result;
      if (typeof sent === 'string') return { messageId: sent, isNew: false };
      queueUserMessage(draft, key, { messageId, text, at: Date.now() });
      if (task) {
        const { brief } = task;
        if (brief === undefined)
          throw new BotMutationError('not-found', 'That task is no longer suggested.');
        draft.handedTasks.push({ ...task, brief, messageId });
      }
      return { messageId, isNew: true };
    });
    return value;
  }

  /** Stores a message the user wrote to teammates in Bot's chat, once per request. False for a repeat. */
  async recordToTeammates(
    text: string,
    messageId: string,
    teammates: readonly Pick<Teammate, 'id' | 'name'>[],
  ): Promise<boolean> {
    const key = requestKey(messageId, 'send', text);
    const { value } = await this.mutate((draft) => {
      if (findIntent(draft, key)) return false;
      draft.intents.push({ ...key, state: 'delivered', result: messageId });
      addToTeammates(draft, teammates, { id: messageId, text, at: Date.now() });
      return true;
    });
    return value;
  }

  /** `atWork` is who still works on a message from this chat. */
  async recordTeammateAnswer(
    answer: Parameters<typeof addTeammateAnswer>[1],
    atWork: () => Iterable<string>,
  ): Promise<void> {
    await this.mutate((draft) => {
      addTeammateAnswer(draft, answer, Date.now());
      draft.home.teammates = [...atWork()];
    });
  }

  /** Records one timeline event on a commitment. */
  async recordEvent(event: BotTimelineEvent, preview: string): Promise<void> {
    await this.mutate((draft) => {
      showEvent(draft, event, preview);
    });
  }

  /** Shows which teammates are at work for this chat, and that `messageId` reached its own. */
  async recordTeammates(atWork: () => Iterable<string>, messageId?: string): Promise<void> {
    await this.mutate((draft) => {
      draft.home.teammates = [...atWork()];
      if (messageId !== undefined) markDelivery(draft, new Set([messageId]), 'delivered');
    });
  }

  async recoverTeammateTalk(pendingAsks: ReadonlySet<string>): Promise<void> {
    await this.mutate((draft) => {
      recoverTeammateTalk(draft, pendingAsks, Date.now());
    });
  }

  /** Shows in Home's conversation what the user's own message changed in Settings. */
  async recordNewSetting(text: string): Promise<void> {
    await this.mutate((draft) => {
      const at = Date.now();
      addHomeMessage(draft, { kind: 'notice', id: randomUUID(), at, text, newSetting: true });
    });
  }

  /** Takes back a message Home has not been given. A repeat changes nothing. */
  async withdrawHomeMessage(messageId: string): Promise<{ seq: number; task?: BotHandedTask }> {
    const { seq, value: task } = await this.mutate((draft) => {
      const message = draft.conversation.find(({ id }) => id === messageId);
      if (message?.kind !== 'user')
        throw new BotMutationError('not-found', 'That is not a message you sent Bot.');
      if (message.delivery === 'cancelled') return undefined;
      if (message.delivery !== 'queued' || isHandedOver(draft, messageId))
        throw new BotMutationError('refused', 'It is too late to take that message back.');
      draft.home.queued = draft.home.queued.filter((item) => item.messageId !== messageId);
      message.delivery = 'cancelled';
      const handed = draft.handedTasks.find((task) => task.messageId === messageId);
      draft.handedTasks = draft.handedTasks.filter((task) => task !== handed);
      return handed;
    });
    return { seq, task };
  }

  /**
   * A Home turn that failed before it was done. The user sees why, and Home
   * goes on at `retryAt`, or with their next message.
   */
  async recordHomeFailure(
    failure: { segment: string; text: string; limit?: UsageLimit },
    retryAt: number,
  ): Promise<void> {
    await this.mutate((draft) => {
      const now = Date.now();
      addFailureNotice(draft, failure, now);
      tellHome(
        draft,
        'turn',
        `Your last turn failed before it ended: ${failure.text} ${GO_ON}`,
        now,
      );
      holdHome(draft, 'updates', { until: retryAt, reason: failure.text });
    });
  }

  /** One finished message Home wrote to the user. */
  async recordHomeReply(segment: string, text: string): Promise<void> {
    await this.mutate((draft) => {
      delete draft.home.answering;
      addHomeMessage(draft, { kind: 'bot', id: randomUUID(), at: Date.now(), text, segment });
    });
  }

  /** Bot's reaction to a message the user sent. */
  async reactToUser(
    messageId: string,
    reaction: string,
    requireCurrent: () => void,
  ): Promise<void> {
    await this.mutate((draft) => {
      requireCurrent();
      reactToUser(draft, messageId, reaction);
    });
  }

  /** The user's reaction to a message Bot wrote. */
  async reactToBot(messageId: string, reaction: string | null): Promise<number> {
    const { seq } = await this.mutate((draft) => {
      if (!reactToBot(draft, messageId, reaction, Date.now()))
        throw new BotMutationError('not-found', 'That is not a message Bot wrote.');
    });
    return seq;
  }

  /**
   * Stores a background update, replacing an unclaimed one with the same key, and opens a short
   * coalescing window. It goes to the agent that `about` helps, if there is one. Without an
   * item it records only the effect.
   */
  async queueInboxItem(
    item: NewInboxItem | undefined,
    coalesceUntil: number,
    effect?: {
      key: EffectKey;
      requireCurrent?: () => void;
      destination?: BotIntent['destination'];
      /** What else this effect records, in the same commit and so only once. */
      record?: (draft: BotRecord, now: number) => void;
    },
  ): Promise<string> {
    const id = randomUUID();
    const at = Date.now();
    const { value } = await this.mutate((draft) => {
      effect?.requireCurrent?.();
      const existing = effect && findIntent(draft, effect.key)?.result;
      if (typeof existing === 'string') return existing;
      if (item) {
        const { about, ...news } = structuredClone(item);
        queueForHome(draft, { ...news, id, at }, coalesceUntil, about);
      }
      effect?.record?.(draft, at);
      if (effect) {
        const { key, destination } = effect;
        draft.intents.push({
          ...key,
          state: 'delivered',
          result: id,
          ...(destination !== undefined && { destination: structuredClone(destination) }),
        });
      }
      return id;
    });
    return value;
  }

  /**
   * Records the Home turn about to be handed over, one at a time. False when
   * the selection went stale while it was chosen: a background turn yields to
   * any queued user message and to a pause, every claimed message and item must
   * still be queued, and no turn starts while a settings change is being applied.
   */
  async claimHomeDelivery(delivery: BotHomeDelivery): Promise<boolean> {
    const claim = structuredClone(delivery);
    const { value } = await this.mutate((draft) => {
      if (draft.delivery) throw new BotMutationError('refused', 'A Home delivery is in flight.');
      if (draft.home.activeAppSessionId !== claim.segment) {
        throw new BotMutationError('stale', 'That Home segment is no longer active.');
      }
      if (homeChanging(draft.home)) return false;
      if (claim.steered && !draft.home.busy) return false;
      const queued = new Set(draft.home.queued.map(({ messageId }) => messageId));
      const items = new Set(draft.inbox.map(({ id }) => id));
      const isReading =
        draft.proposalReading !== undefined && claim.itemIds.includes(draft.proposalReading.id);
      const background = claim.messageIds.length === 0 && !isReading;
      if ((background && draft.paused) || (claim.messageIds.length === 0 && queued.size > 0))
        return false;
      if (
        !claim.messageIds.every((id) => queued.has(id)) ||
        !claim.itemIds.every((id) => items.has(id))
      )
        return false;
      draft.delivery = claim;
      draft.home.busy = true;
      if (claim.messageIds.length > 0 && !claim.steered) draft.home.answering = claim.messageIds;
      releaseHome(draft, 'all');
      if (background) releaseHome(draft, 'updates');
      return true;
    });
    return value;
  }

  /** Binds a Stop to the turn it ends, if any. A repeat gets the first one's turn back. */
  async recordHomeStop(requestId: string, turn?: string): Promise<string | undefined> {
    const key = requestKey(requestId, 'stop');
    const { value } = await this.mutate((draft) => {
      const stopped = findIntent(draft, key);
      if (stopped) return stopped.result;
      draft.intents.push({ ...key, state: 'delivered', ...(turn && { result: turn }) });
      const { activeAppSessionId: home } = draft.home;
      if (home !== undefined) expireGrants(draft, Date.now(), home);
      return turn;
    });
    return typeof value === 'string' ? value : undefined;
  }

  /**
   * Settles the in-flight Home delivery. One steered into the turn under way
   * never ends that turn. Delivered input leaves the queues and
   * Home stays busy until its turn ends; held input stays queued until `retry`,
   * and its reason is shown. Input that may or may not have arrived is never
   * sent again: the user can check its messages, which show as unknown, and its
   * background items move to `unconfirmedItems`.
   */
  async settleHomeDelivery(
    deliveryId: string,
    outcome: HomeDeliveryOutcome,
    retry?: { until: number; reason?: string },
  ): Promise<void> {
    await this.mutate((draft) => {
      const { delivery } = draft;
      if (delivery?.deliveryId === deliveryId) settleDelivery(draft, delivery, outcome, retry);
    });
  }

  /** Lets what waits for Home go now. */
  async endHomeHold(what: 'all' | 'updates'): Promise<void> {
    await this.mutate((draft) => {
      releaseHome(draft, what);
    });
  }

  /** Withdraws a question Home asked, as when the user answered it in the chat. It proves nothing. */
  async closeQuestion(decisionId: string, requireCurrent: () => void): Promise<void> {
    await this.mutate((draft) => {
      requireCurrent();
      closeQuestion(draft, decisionId, Date.now());
    });
  }

  /** Holds background items, as when a background wake was not admitted. */
  async holdInbox(until: number, reason: string): Promise<void> {
    await this.mutate((draft) => {
      holdHome(draft, 'updates', { until, reason });
    });
  }

  /** Ends a turn DROIDEX closed in the middle of, and has Home go on with it. */
  async recoverHomeTurn(): Promise<void> {
    await this.mutate((draft) => {
      if (draft.home.busy)
        tellHome(draft, 'turn', `DROIDEX closed before your last turn ended. ${GO_ON}`, Date.now());
      endTurn(draft.home);
    });
  }

  async endHomeTurn(endedReadingId?: string): Promise<void> {
    await this.mutate((draft) => {
      endTurn(draft.home);
      if (endedReadingId) revertReadingIfActive(draft, endedReadingId);
    });
  }

  /**
   * Creates a commitment once per effect: the same key and input return the
   * first commitment's id, and the same key with another input is refused.
   */
  async createCommitment(
    key: EffectKey,
    commitment: Omit<BotCommitment, 'revision'>,
    requireCurrent?: () => void,
  ): Promise<{ commitmentId: string; created: boolean }> {
    const saved: BotCommitment = { ...structuredClone(commitment), revision: 0 };
    const { value } = await this.mutate((draft) => {
      requireCurrent?.();
      if (saved.status === 'verified')
        throw new BotMutationError('refused', 'Use item_finish to verify a Bot commitment.');
      const existing = findIntent(draft, key);
      const firstId = objectValue(existing?.result)?.commitmentId;
      if (typeof firstId === 'string') return { commitmentId: firstId, created: false };
      if (draft.commitments.some((item) => item.commitmentId === saved.commitmentId)) {
        throw new BotMutationError('refused', 'That Bot commitment already exists.');
      }
      const source = draft.conversation.find(({ id }) => id === saved.sourceMessageId);
      if (source?.kind === 'user') saved.source = { text: source.text, at: source.at };
      draft.commitments.push(saved);
      draft.intents.push({
        ...key,
        state: 'delivered',
        result: { commitmentId: saved.commitmentId },
      });
      return { commitmentId: saved.commitmentId, created: true };
    });
    return value;
  }

  /** Sets a reminder, or gives the one with its id another time, rhythm or reason. */
  async setTimeWatch(
    watch: Extract<BotWatch, { kind: 'time' }>,
    requireCurrent?: () => void,
  ): Promise<void> {
    await this.mutate((draft) => {
      requireCurrent?.();
      requireOpen(draft, watch.commitmentId);
      removeReminders(draft, ({ watchId }) => watchId === watch.watchId);
      draft.watches.push(structuredClone(watch));
    });
  }

  /** Bot is to hear at once of a chat or Project, for the latest reason it gave, and for a commitment until that ends. */
  async watchChat(
    chat: string,
    { reason, commitmentId }: ChatWatchReason,
    requireCurrent?: () => void,
  ): Promise<string> {
    const { value } = await this.mutate((draft) => {
      requireCurrent?.();
      requireOpen(draft, commitmentId);
      const watch = chatWatchFor(draft, chat, commitmentId);
      watch.reason = reason;
      renewChatWatch(watch);
      return watch.watchId;
    });
    return value;
  }

  /** Bot did something in a chat or Project and waits for what comes of it, by the watches it has or a new one. */
  async followChat(chat: string, reason: string): Promise<void> {
    await this.mutate((draft) => {
      const watches = draft.chatWatches.filter((watch) => watch.chat === chat);
      if (watches.length === 0) draft.chatWatches.push(newChatWatch(chat, reason));
      watches.forEach(renewChatWatch);
    });
  }

  /** The user hands a chat of theirs to Bot, for one commitment if it names that, or takes it back. */
  async handleChat(
    chat: string,
    { handled, commitmentId }: ChatHandover,
    requireCurrent: () => void,
  ): Promise<void> {
    await this.mutate((draft) => {
      requireCurrent();
      if (handled) requireOpen(draft, commitmentId);
      // What an earlier handover was for ends here, though Bot goes on following the chat for a commitment.
      draft.chatWatches = draft.chatWatches.filter(
        (watch) => watch.chat !== chat || !watch.handled || watch.commitmentId,
      );
      for (const watch of draft.chatWatches) if (watch.chat === chat) delete watch.handled;
      if (handled) chatWatchFor(draft, chat, commitmentId).handled = true;
    });
  }

  /** Whether Home hears of every chat of the user's, or only of those Bot watches. */
  async followChats(follow: 'all' | 'watched', requireCurrent: () => void): Promise<void> {
    await this.mutate((draft) => {
      requireCurrent();
      if (follow === 'all') delete draft.watchedChatsOnly;
      else draft.watchedChatsOnly = true;
    });
  }

  /** How chats and Projects of the user's stood at `readAt`. A watch on a chat ends with it, unless it is to stay. */
  async tellChatNews(news: readonly ChatNewsLine[], readAt: number): Promise<void> {
    await this.mutate((draft) => {
      const at = Date.now();
      const tell = (chat: string, text: string, commitmentId?: string) => {
        const key = commitmentId ? `chat:${chat}:${commitmentId}` : `chat:${chat}`;
        const item = { id: randomUUID(), source: 'chat', key, text, at } as const;
        queueForHome(draft, { ...item, ...(commitmentId && { commitmentId }) }, at);
      };
      for (const { chat, line, isProject, hasAgents } of news) {
        const watches = draft.chatWatches.filter((watch) => watch.chat === chat);
        if (watches.length === 0) tell(chat, line);
        for (const watch of watches) {
          const { commitmentId, handled, reason } = watch;
          tell(chat, `${line} You watch it: ${reason}`, commitmentId);
          // One set since then waits for what comes next.
          if (hasAgents || watch.since > readAt) continue;
          if (isProject || commitmentId || handled) watch.heard = readAt;
          else draft.chatWatches = draft.chatWatches.filter((item) => item !== watch);
        }
      }
    });
  }

  /** Tells Home of recent own chats to consider for a teammate, and records when this look ran. */
  async tellTeammateLook(text: string, lookedAt: number): Promise<void> {
    await this.mutate((draft) => {
      if (!isLookDue(draft, lookedAt)) return;
      draft.teammateLook = { lastLookAt: lookedAt, declined: recentlyDeclined(draft, lookedAt) };
      queueForHome(
        draft,
        { id: randomUUID(), source: 'home', key: 'teammate-look', text, at: lookedAt },
        lookedAt,
      );
    });
  }

  /** Applies a teammate proposal change inside the store's mutation queue. */
  changeProposal<T>(
    change: (
      draft: BotRecord,
      now: number,
      fail: (code: 'not-found' | 'refused', message: string) => never,
    ) => T,
  ): Promise<{ seq: number; value: T }> {
    return this.mutate((draft) =>
      change(draft, Date.now(), (code, message) => {
        throw new BotMutationError(code, message);
      }),
    );
  }

  /** Home hears of a PR that its child opened, with the watch on it. */
  async addPrWatch(
    watch: BotPrWatch,
    requireCurrent?: () => void,
    isOpening = false,
  ): Promise<BotPrWatch> {
    const { value } = await this.mutate((draft) => {
      requireCurrent?.();
      const known = isOpening && standingPrWatch(draft, watch);
      if (known) return known;
      const saved = addPrWatch(draft, structuredClone(watch));
      return saved;
    });
    return value;
  }

  async cancelWatch(watchId: string, requireCurrent?: () => void) {
    const { value } = await this.mutate((draft) => {
      requireCurrent?.();
      const chatWatch = draft.chatWatches.find((item) => item.watchId === watchId);
      if (chatWatch) {
        draft.chatWatches = draft.chatWatches.filter((item) => item !== chatWatch);
        return { kind: 'chat' as const, state: 'cancelled' as const };
      }
      const watch = draft.watches.find((item) => item.watchId === watchId);
      if (!watch) throw new BotMutationError('not-found', `There is no watch ${watchId}.`);
      if (watch.kind === 'time') {
        removeReminders(draft, (item) => item === watch);
        return { kind: watch.kind, state: 'cancelled' as const };
      }
      if (watch.state === 'active') {
        watch.state = 'cancelled';
        delete watch.fix;
      }
      return { kind: watch.kind, state: watch.state };
    });
    return value;
  }

  /** The user takes a reminder away. */
  async cancelReminder(watchId: string): Promise<number> {
    const { seq } = await this.mutate((draft) => {
      const watch = draft.watches.find((item) => item.watchId === watchId);
      if (watch?.kind !== 'time')
        throw new BotMutationError('not-found', 'That reminder is no longer set.');
      removeReminders(draft, (item) => item === watch);
      const { commitmentId, reason } = watch;
      const text = `The user removed your reminder "${reason}". Set it again only if they ask.`;
      tellHome(draft, watchId, text, Date.now(), commitmentId);
    });
    return seq;
  }

  /** Changes a PR watch while it is live. Undefined when it has ended. */
  async updatePrWatch<T>(
    watchId: string,
    change: (draft: BotRecord, watch: BotPrWatch) => T,
  ): Promise<T | undefined> {
    const { value } = await this.mutate((draft) => {
      const watch = activePrWatch(draft, watchId);
      return watch && change(draft, watch);
    });
    return value;
  }

  /** Nothing came from a child at work for this long. */
  async childQuiet(chat: string, minutes: number): Promise<void> {
    await this.mutate((draft) => {
      childQuiet(draft, chat, minutes, Date.now());
    });
  }

  /** A child stopped before it answered this delivery, which Home hears once. */
  async childStopped(chat: string, deliveryActionId: string, ending: ChildEnding): Promise<void> {
    await this.mutate((draft) => {
      childStopped(draft, chat, deliveryActionId, ending, Date.now());
    });
  }

  /**
   * Tells Home of each time watch that is due, once, of each PR watch that ran
   * out, and of each commitment that nothing has moved for a while. `isWorking` says whether a
   * chat runs a turn now.
   */
  async fireDue(now: number, isWorking: (chat: string) => boolean): Promise<void> {
    await this.mutate((draft) => {
      tellStandstills(draft, now, isWorking);
      for (const watch of draft.watches) {
        if (watch.state !== 'active') continue;
        if (watch.kind === 'pr') {
          if (watch.until > now) continue;
          closePrWatch(draft, watch, 'expired', {
            text: `The watch on PR #${String(watch.prNumber)} reached its end. Set it again with watch_set to go on.`,
            shown: `Bot stopped watching PR #${String(watch.prNumber)}.`,
          });
          continue;
        }
        if (watch.at > now) continue;
        const { watchId, commitmentId, reason, at, repeat } = watch;
        const next = nextTime(watch, now);
        if (next === undefined) watch.state = 'due';
        else watch.at = next;
        const last = repeat ? ' That was its last time.' : '';
        const after = next === undefined ? last : ` Next ${localTime(next)}.`;
        queueForHome(
          draft,
          {
            id: randomUUID(),
            source: 'timer',
            ...(commitmentId && { commitmentId }),
            key: reminderKey(watchId),
            text: `Your reminder ${watchId} was due ${localTime(at)}${rhythmNote(watch)}: ${reason}${after}`,
            at: now,
          },
          now,
        );
      }
    });
  }
}
