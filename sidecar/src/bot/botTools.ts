import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isBotReaction, type BotEvidenceKind, type BotLogin } from '@droidex/protocol';
import { canonicalPrRepo } from '../pullRequests/prRepo.js';
import type { BotToolHandler } from './botMcpServer.js';
import type { BotRouteInput } from './botRouter.js';
import type { BotHomeHost } from './BotRuntime.js';
import {
  UserStopError,
  type BotService,
  type ChatHandover,
  type ChatWatchReason,
} from './BotService.js';
import { isOpenCommitment, type BotChildLaunch, type BotCommitment } from './botStore.js';
import type { ChatNews } from './chatNews.js';
import { FolderGrantError } from './childFolder.js';
import type { BotChildLauncher, ChildStartInput } from './childLaunch.js';
import { messageChild, type ChildMessageContext, type ChildMessageInput } from './childMessages.js';
import { updateChildSettings, type ChildSettingsInput } from './childSettings.js';
import { listChildren, readChild, type ChildStatusHost } from './childStatus.js';
import { ALLOW_ANY_FOLDER, ALLOW_FOLDER, ALLOW_REPLACEMENT } from './commitments.js';
import { awaitsUser, decisionIdFor, decisionsOf, type BotDecisions } from './decisions.js';
import { finishItem, type EvidenceSources, type FinishInput } from './evidence.js';
import type { EvidenceTarget } from './evidenceSchema.js';
import { mergeOrAsk, type MergeInput } from './prMerge.js';
import { projectToolHandlers } from './projectTools.js';
import {
  sessionApproval,
  sessionHandover,
  type SessionApprovalInput,
  type UserApprovals,
} from './userApprovals.js';
import { startDesign, startSession, type DesignInput, type SessionInput } from './userChats.js';
import type { BotWatches, WatchSetInput } from './watches.js';

// Home's tool handlers. Inputs arrive already checked against the declarations
// in botMcpServer.ts; a handler checks authority and state, then acts through
// BotService. A refusal is one sentence that names the fix.

export interface HomeToolContext extends EvidenceSources {
  service: BotService;
  children?: BotChildLauncher;
  /** Where chat_message delivers and chat_read looks, and the decisions an answer must never settle. */
  host?: ChildMessageContext['host'] &
    ChildStatusHost &
    Pick<BotHomeHost, 'projects' | 'leadSaid' | 'startUserChat'>;
  decisions?: BotDecisions;
  userApprovals?: UserApprovals;
  watches?: BotWatches;
  news?: ChatNews;
  cancelItem?: (id: string, revision: number, requireHome: () => void) => Promise<unknown>;
  /** Throws when the calling segment is no longer Home's active one. */
  requireCurrent: () => void;
  /**
   * The Home turn calling: its delivery, so a call the model repeats in that
   * turn is one effect, the user's messages it answers, if any, the one a new
   * commitment comes from, and the user's last edit of its memory that it knows.
   */
  turn: () =>
    | {
        deliveryId: string;
        messageIds?: readonly string[];
        sourceMessageId?: string;
        memoryRevision: number;
      }
    | undefined;
}

interface ChatWatchInput extends ChatWatchReason {
  kind: 'chat';
  chat?: string;
}

interface CriterionInput {
  text: string;
  evidence: BotEvidenceKind;
  target?: EvidenceTarget;
}

interface ItemSaveInput {
  id?: string;
  title: string;
  goal: string;
  scope: string;
  asked?: string;
  criteria: CriterionInput[];
  expectedRevision?: number;
}

interface AskUserInput {
  items: { commitmentId: string; question: string; options: string[]; recommendation: string }[];
}

interface ItemListInput {
  status?: string;
  since?: string;
}

type Criterion = BotCommitment['criteria'][number];

const APPROVE_REPLACEMENT = 'Approve proposed change';

export function homeToolHandlers(context: HomeToolContext): Record<string, BotToolHandler> {
  return {
    item_save: (input, requireRuntime) =>
      saveItem(context, input as unknown as ItemSaveInput, requireRuntime),
    item_list: (input) => {
      context.requireCurrent();
      return Promise.resolve(listItems(context, input as ItemListInput));
    },
    item_finish: (input, requireRuntime) =>
      finishItem(
        context.service,
        context,
        input as unknown as FinishInput,
        itemTurn(context, requireRuntime),
      ),
    item_cancel: (input, requireRuntime) =>
      cancelItem(
        context,
        input as unknown as { id: string; revision: number },
        itemTurn(context, requireRuntime),
      ),
    chat_start: (input, requireRuntime) =>
      startChild(context, input as unknown as ChildStartInput, requireRuntime),
    chat_list: (input) => {
      const { service, host } = childReads(context);
      return Promise.resolve(listChildren(service, host, input.commitmentId));
    },
    chat_read: (input) => {
      const { service, host } = childReads(context);
      return readChild(service, host, input.chat);
    },
    chat_message: (input) => sendToChild(context, input as unknown as ChildMessageInput),
    chat_update_settings: (input, requireRuntime) =>
      changeChildSettings(context, input as unknown as ChildSettingsInput, requireRuntime),
    chat_stop: (input) => stopChild(context, input.chat),
    route: (input, requireRuntime) =>
      routeChildWork(
        context,
        input as unknown as Pick<BotRouteInput, 'commitmentId' | 'kind' | 'depth' | 'prefer'>,
        requireRuntime,
      ),
    models: (input) => listModels(context, input as unknown as ModelsInput),
    pr_status: (input) => readPrStatusTool(context, input as unknown as { pr: string }),
    pr_merge: (input, requireRuntime) =>
      mergeTool(context, input as unknown as MergeInput, itemTurn(context, requireRuntime)),
    watch_set: (input) => setWatchTool(context, input as unknown as WatchSetInput | ChatWatchInput),
    watch_cancel: (input) => cancelWatchTool(context, input as unknown as { watchId: string }),
    watch_chats: async (input) => {
      const { follow } = input as { follow: 'all' | 'watched' };
      await context.service.followChats(follow, context.requireCurrent);
      return { follow };
    },
    session_approval: (input, requireRuntime) =>
      sessionApproval(
        context,
        input as unknown as SessionApprovalInput,
        itemTurn(context, requireRuntime),
      ),
    session_handover: (input, requireRuntime) =>
      sessionHandover(
        context,
        input as unknown as ChatHandover & { sessionId: string },
        itemTurn(context, requireRuntime),
      ),
    ...projectToolHandlers(context, (requireRuntime) => itemTurn(context, requireRuntime)),
    session_start: (input, requireRuntime) =>
      startSession(context, input as unknown as SessionInput, itemTurn(context, requireRuntime)),
    design_start: (input, requireRuntime) =>
      startDesign(context, input as unknown as DesignInput, itemTurn(context, requireRuntime)),
    react: (input) => react(context, input as { emoji: string }),
    memory_list: () => {
      context.requireCurrent();
      return Promise.resolve(context.service.peek(({ memory }) => memory.items));
    },
    memory_save: async (input) => {
      const { text, id } = input as { text: string; id?: string };
      // A new note overwrites nothing the user wrote.
      const requireCurrent = id === undefined ? context.requireCurrent : memoryAsRead(context);
      return { id: await context.service.remember(text, id, requireCurrent) };
    },
    memory_forget: async (input) => {
      const { id } = input as { id: string };
      await context.service.forget(id, memoryAsRead(context));
      return { id, forgotten: true };
    },
    ask_user: (input) => askUser(context, input as unknown as AskUserInput),
    close_question: async (input) => {
      const { decisionId } = input as { decisionId: string };
      await context.service.closeQuestion(decisionId, context.requireCurrent);
      return { decisionId, state: 'closed' };
    },
  };
}

/** Refuses a change to what Home remembers once the user edited it during this turn. */
function memoryAsRead({ requireCurrent, turn }: HomeToolContext) {
  const calling = turn();
  return ({ userRevision }: { userRevision: number }) => {
    requireCurrent();
    if (calling && calling.memoryRevision !== userRevision)
      throw new Error(
        'The user edited your memory during this turn, so nothing was changed. You get their version with your next turn.',
      );
  };
}

async function react(context: HomeToolContext, { emoji }: { emoji: string }) {
  if (!isBotReaction(emoji)) throw new Error('React with exactly one emoji.');
  const messageId = context.turn()?.messageIds?.at(-1);
  if (!messageId) throw new Error('This turn answers no message from the user.');
  await context.service.reactToUser(messageId, emoji, context.requireCurrent);
  return { reacted: emoji };
}

function itemTurn(context: HomeToolContext, requireRuntime?: () => void) {
  const deliveryId = context.turn()?.deliveryId;
  return () => {
    requireRuntime?.();
    context.requireCurrent();
    if (!deliveryId || context.turn()?.deliveryId !== deliveryId)
      throw new Error('Use this tool from the active Home turn.');
  };
}

/** Only what the user says drops an outcome, never an update or a child's report. */
async function cancelItem(
  { cancelItem: cancel, turn }: HomeToolContext,
  { id, revision }: { id: string; revision: number },
  requireTurn: () => void,
) {
  requireTurn();
  if (!cancel) throw new Error('Commitments cannot be cancelled here.');
  if (!turn()?.messageIds?.length)
    throw new Error('Only the user drops an outcome, and this turn answers no message of theirs.');
  await cancel(id, revision, requireTurn);
  return { id, status: 'cancelled' };
}

async function readPrStatusTool(context: HomeToolContext, input: { pr: string }) {
  context.requireCurrent();
  if (!context.watches) throw new Error('Pull request status is unavailable.');
  return context.watches.prStatus(input, context.requireCurrent);
}

async function mergeTool(
  { service, watches, turn: readTurn }: HomeToolContext,
  input: MergeInput,
  requireTurn: () => void,
) {
  requireTurn();
  const turn = readTurn();
  if (!watches || !turn) throw new Error('Ask to merge from an active Home turn.');
  requireOpen(service, input.commitmentId);
  return mergeOrAsk({ service, watches }, input, turn.deliveryId, requireTurn);
}

async function setWatchTool(context: HomeToolContext, input: WatchSetInput | ChatWatchInput) {
  context.requireCurrent();
  const turn = context.turn();
  if (!context.watches || !turn) throw new Error('Set a watch from an active Home turn.');
  const requireTurn = itemTurn(context);
  if (input.kind !== 'chat') return context.watches.setWatch(input, turn.deliveryId, requireTurn);
  const { kind, chat, ...watch } = input;
  if (!context.news || !chat) throw new Error('Pass chat, the id of the chat or Project.');
  return { watchId: await context.news.watch(chat, watch, requireTurn), kind, chat };
}

async function cancelWatchTool(context: HomeToolContext, input: { watchId: string }) {
  context.requireCurrent();
  if (!context.watches) throw new Error('Watch controls are unavailable.');
  return context.watches.cancelWatch(input, context.requireCurrent);
}

function childReads({ service, host, requireCurrent }: HomeToolContext) {
  requireCurrent();
  if (!host) throw new Error('Children cannot be read here.');
  return { service, host };
}

async function sendToChild(context: HomeToolContext, input: ChildMessageInput) {
  const { service, host, decisions, requireCurrent } = context;
  requireCurrent();
  const turn = context.turn();
  if (!host || !turn) throw new Error('Message a child from an active Home turn.');
  const requireTurn = () => {
    requireCurrent();
    if (context.turn()?.deliveryId !== turn.deliveryId)
      throw new Error('The Home turn ended before the message was sent; nothing was sent.');
  };
  return messageChild(
    { service, host, decisions, requireCurrent: requireTurn },
    turn.deliveryId,
    input,
  );
}

function requireOpen(service: BotService, commitmentId: string): void {
  const commitment = service.peek(({ commitments }) =>
    commitments.find((item) => item.commitmentId === commitmentId),
  );
  if (!commitment || !isOpenCommitment(commitment))
    throw new Error(`Ask about an open commitment from item_list; ${commitmentId} is not one.`);
}

/** Opens one decision per question; the user's answers come back to Home as inbox items. */
async function askUser(context: HomeToolContext, input: AskUserInput) {
  const { service, requireCurrent } = context;
  requireCurrent();
  const turn = context.turn();
  if (!turn) throw new Error('Ask the user from an active Home turn.');
  const decisionIds: string[] = [];
  for (const { commitmentId, question, options, recommendation } of input.items) {
    requireOpen(service, commitmentId);
    const decision = await service.openDecision(
      {
        id: decisionIdFor(turn.deliveryId, commitmentId, question),
        commitmentId,
        subject: { kind: 'user-choice', question, options, recommendation },
      },
      requireCurrent,
    );
    decisionIds.push(decision.id);
  }
  return {
    decisionIds,
    next: 'The answers arrive as updates; carry on with other work meanwhile.',
  };
}

async function routeChildWork(
  { children, requireCurrent }: HomeToolContext,
  input: Pick<BotRouteInput, 'commitmentId' | 'kind' | 'depth' | 'prefer'>,
  requireRuntime?: () => void,
) {
  if (!children) throw new Error('Child routing is unavailable.');
  return children.route(input, () => {
    requireRuntime?.();
    requireCurrent();
  });
}

interface ModelsInput {
  login: BotLogin;
  search?: string;
}

function listModels({ children, requireCurrent }: HomeToolContext, input: ModelsInput) {
  requireCurrent();
  if (!children) throw new Error('Child routing is unavailable.');
  return children.models(input.login, input.search);
}

async function startChild(
  context: HomeToolContext,
  input: ChildStartInput,
  requireRuntime?: () => void,
) {
  const { requireCurrent, children } = context;
  requireCurrent();
  const turn = context.turn();
  if (!children || !turn) throw new Error('Start a child from an active Home turn.');
  const requireTurn = () => {
    requireRuntime?.();
    requireCurrent();
    if (context.turn()?.deliveryId !== turn.deliveryId)
      throw new Error('The Home turn ended before the child was reserved.');
  };
  try {
    return await children.start(input, requireTurn);
  } catch (error) {
    if (error instanceof UserStopError)
      return askToReplace(context, error.stopped, turn.sourceMessageId, requireTurn);
    if (error instanceof FolderGrantError)
      return askForFolder(
        context,
        input.commitmentId,
        error.folder,
        turn.sourceMessageId,
        requireTurn,
      );
    throw error;
  }
}

/**
 * Asks the user whether another child may take the place of one they stopped.
 * A question they have not answered is reused. An answered one stands for the
 * message that opened it, so a later message can lead to another.
 */
async function askToReplace(
  { service }: HomeToolContext,
  { appSessionId: chat, commitmentId, title }: BotChildLaunch,
  sourceMessageId: string | undefined,
  requireCurrent: () => void,
) {
  const digest = createHash('sha256')
    .update(JSON.stringify(['replace', chat, sourceMessageId]))
    .digest('hex');
  const { id, state } = await service.openDecision(
    {
      id: `d_${digest.slice(0, 32)}`,
      commitmentId,
      replaces: chat,
      subject: {
        kind: 'user-choice',
        question: `You stopped "${title}". May Bot start another child in its place?`,
        options: ['Keep it stopped', ALLOW_REPLACEMENT],
      },
    },
    requireCurrent,
  );
  return {
    decisionId: id,
    next:
      state === 'approved'
        ? 'The user stopped this child and did not allow a replacement. Start none.'
        : 'The user stopped this child, so no replacement started. Call chat_start again once they allow it.',
  };
}

/** Asks the user whether Bot may work in a folder. One question stands for it as `askToReplace` says. */
async function askForFolder(
  { service }: HomeToolContext,
  commitmentId: string,
  folder: string,
  sourceMessageId: string | undefined,
  requireCurrent: () => void,
) {
  const { id, state } = await service.openDecision(
    {
      id: decisionIdFor('folder', folder, commitmentId, sourceMessageId ?? ''),
      commitmentId,
      folder,
      subject: {
        kind: 'user-choice',
        question: `May Bot work in ${folder}?`,
        options: ['Keep Bot out', ALLOW_FOLDER, ALLOW_ANY_FOLDER],
      },
    },
    requireCurrent,
  );
  return {
    decisionId: id,
    next:
      state === 'approved'
        ? 'The user did not let you work in this folder. Start nothing there.'
        : 'Nothing started yet. The user has a card that asks them whether you may work in this folder, so do not ask it yourself. Call chat_start again once they allow it.',
  };
}

async function changeChildSettings(
  context: HomeToolContext,
  input: ChildSettingsInput,
  requireRuntime?: () => void,
) {
  const { service, children, host, decisions } = context;
  if (!children || !host) throw new Error('Child controls are unavailable.');
  const requireCurrent = itemTurn(context, requireRuntime);
  return updateChildSettings({ service, children, host, decisions, requireCurrent }, input);
}

async function stopChild(context: HomeToolContext, chat: unknown) {
  const { requireCurrent, children, service } = context;
  requireCurrent();
  if (!children) throw new Error('Child controls are unavailable.');
  if (typeof chat !== 'string') throw new Error('Choose an owned child from chat_list.');
  const card = service.peek((bot) =>
    decisionsOf(bot, chat).find(
      ({ subject, command, forHome, putOff, callbackGone }) =>
        subject.kind === 'native-permission' &&
        command !== undefined &&
        !forHome &&
        (putOff === true || !callbackGone),
    ),
  );
  if (card)
    throw new Error(
      `${card.id} still waits for the user, and only this child can run that step after their yes. ${card.putOff ? '' : 'Put the step off with session_approval and deny, and have the child do the rest. '}Leave it at rest once it is done, which costs nothing, or take a card that was put off back with close_question first if nobody needs it any more.`,
    );
  return children.stop(chat, requireCurrent);
}

function newCriterion(
  { text, evidence, target }: CriterionInput,
  afterDispatch: boolean,
): Criterion {
  return {
    id: `k_${randomUUID().slice(0, 8)}`,
    text,
    evidence,
    ...(target && { target }),
    state: 'missing',
    ...(afterDispatch && { addedAfterDispatch: true as const }),
  };
}

function reviseCriteria(current: BotCommitment, inputs: readonly CriterionInput[]) {
  const frozen = current.criteriaFrozenAt !== undefined;
  const unused = [...current.criteria];
  const criteria = inputs.map((input) => {
    const index = unused.findIndex(
      ({ text, evidence, target }) =>
        text === input.text &&
        evidence === input.evidence &&
        isDeepStrictEqual(target, input.target),
    );
    if (index === -1) return newCriterion(input, frozen);
    return unused.splice(index, 1)[0];
  });
  return { criteria, removed: unused };
}

/** The user's message a new commitment comes from: the only one of this turn with the words `asked`, or the newest. */
function sourceOf(
  service: BotService,
  { messageIds = [], sourceMessageId }: NonNullable<ReturnType<HomeToolContext['turn']>>,
  asked: string | undefined,
): string | undefined {
  if (asked === undefined) return sourceMessageId;
  const quoted = service.peek(({ conversation }) =>
    conversation.filter(
      (message) =>
        message.kind === 'user' && messageIds.includes(message.id) && message.text.includes(asked),
    ),
  );
  return quoted.length === 1 ? quoted[0]?.id : sourceMessageId;
}

async function saveItem(
  context: HomeToolContext,
  input: ItemSaveInput,
  requireRuntime?: () => void,
) {
  const { service } = context;
  const requireCurrent = itemTurn(context, requireRuntime);
  context.requireCurrent();
  if (input.id === undefined && !context.turn()?.sourceMessageId)
    throw new Error('A commitment answers something the user asked; save one after they ask.');
  requireCurrent();
  const now = Date.now();
  const { title, goal, scope } = input;
  for (const { evidence, target } of input.criteria) {
    if (target?.pr && (!canonicalPrRepo(target.pr) || !['ci', 'pr', 'review'].includes(evidence)))
      throw new Error('Use a full GitHub pull request URL only with a CI, PR or review criterion.');
    if (target?.prState && evidence !== 'pr')
      throw new Error('Only a PR criterion has a required PR state.');
    if (evidence === 'pr' && !target?.prState)
      throw new Error('Set the required PR state on every PR criterion.');
  }
  if (input.id === undefined) {
    const turn = context.turn();
    const sourceMessageId = turn && sourceOf(service, turn, input.asked);
    if (!turn || !sourceMessageId) {
      throw new Error('A commitment answers something the user asked; save one after they ask.');
    }
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ title, goal, scope, criteria: input.criteria }))
      .digest('hex');
    const { commitmentId } = await service.createCommitment(
      { actionId: `item_save:${turn.deliveryId}:${title.toLowerCase()}`, fingerprint },
      {
        commitmentId: `c_${randomUUID()}`,
        title,
        goal,
        scope,
        sourceMessageId,
        status: 'ready',
        preview: 'Not started.',
        criteria: input.criteria.map((criterion) => newCriterion(criterion, false)),
        outputs: [],
        changedAt: now,
        createdAt: now,
      },
      requireCurrent,
    );
    return savedResult(service, commitmentId);
  }

  const id = input.id;
  const current = service.peek(({ commitments }) =>
    commitments.find((item) => item.commitmentId === id),
  );
  if (!current)
    throw new Error(
      `There is no commitment ${id}. Leave out id to make a new one, and take the id of one you have from item_list.`,
    );
  if (input.expectedRevision === undefined) {
    throw new Error(`Pass expectedRevision ${String(current.revision)} to revise ${id}.`);
  }
  if (!isOpenCommitment(current)) {
    throw new Error(`${id} is ${current.status}; save a new commitment for new work.`);
  }
  if (current.revision !== input.expectedRevision)
    throw new Error('The commitment changed; read item_list before revising it.');
  const { criteria, removed } = reviseCriteria(current, input.criteria);
  // What the user just said may change it. In any other turn the change is theirs to approve.
  if (
    !context.turn()?.messageIds?.length &&
    current.criteriaFrozenAt !== undefined &&
    (removed.length || goal !== current.goal || scope !== current.scope)
  ) {
    const added = criteria.filter((criterion) => !current.criteria.includes(criterion));
    const question = [
      `Work on "${current.title}" has started. May Bot change it?`,
      [
        ...(title === current.title ? [] : [`New title: ${title}`]),
        ...(goal === current.goal ? [] : [`New goal: ${goal}`]),
        ...(scope === current.scope ? [] : [`New scope: ${scope}`]),
        ...(removed.length ? [`No longer checked: ${criteriaList(removed)}`] : []),
        ...(added.length ? [`Checked from now on: ${criteriaList(added)}`] : []),
      ].join('; '),
    ].join('\n');
    if (question.length > 4_000)
      throw new Error('Shorten the proposed change so the user can review it in full.');
    const key = createHash('sha256')
      .update(
        JSON.stringify([
          id,
          current.goal,
          current.scope,
          current.criteria.map(({ id }) => id),
          title,
          goal,
          scope,
          input.criteria,
        ]),
      )
      .digest('hex');
    const decision = await service.openDecision(
      {
        id: `d_${key.slice(0, 32)}`,
        commitmentId: id,
        criteriaChange: true,
        subject: {
          kind: 'user-choice',
          question,
          options: ['Keep original commitment', APPROVE_REPLACEMENT],
          recommendation: 'Keep original commitment',
        },
      },
      () => {
        requireCurrent();
        if (
          service.peek(
            (bot) => bot.commitments.find((item) => item.commitmentId === id)?.revision,
          ) !== input.expectedRevision
        )
          throw new Error('The commitment changed; read item_list before revising it.');
      },
    );
    if (
      decision.state !== 'approved' ||
      decision.settlement?.by !== 'user' ||
      decision.settlement.choice.kind !== 'option' ||
      decision.settlement.choice.option !== APPROVE_REPLACEMENT
    )
      return {
        ...savedResult(service, id),
        decisionId: decision.id,
        next: 'The original criteria remain in force until the user approves this exact change. Resubmit it with the current revision after approval.',
      };
  }
  await service.saveCommitment(
    input.expectedRevision,
    {
      ...current,
      title,
      goal,
      scope,
      criteria,
      changedAt: now,
    },
    requireCurrent,
  );
  await withdrawChangeCards(service, id);
  return savedResult(service, id);
}

function criteriaList(criteria: readonly CriterionInput[]): string {
  return criteria
    .map(({ text, evidence, target }) => {
      const proof = [evidence, target?.pr, target?.prState].filter(Boolean).join(', ');
      return `${text} (${proof})`;
    })
    .join(', ');
}

/** A card about a change compares it with the commitment as it was, so it ends with the next revision. */
async function withdrawChangeCards(service: BotService, id: string): Promise<void> {
  const cards = service.peek((bot) =>
    bot.decisions.filter(
      (decision) =>
        decision.commitmentId === id &&
        decision.criteriaChange &&
        awaitsUser(decision, bot.policyRevision),
    ),
  );
  for (const card of cards) await service.withdrawDecision(card.id);
}

function savedResult(service: BotService, commitmentId: string) {
  const saved = service.peek((bot) =>
    bot.commitments.find((item) => item.commitmentId === commitmentId),
  );
  if (!saved) throw new Error(`Commitment ${commitmentId} was not saved.`);
  return { id: commitmentId, revision: saved.revision, status: saved.status };
}

function listItems({ service }: HomeToolContext, input: ItemListInput) {
  const since = input.since === undefined ? undefined : Number(input.since);
  if (since !== undefined && !Number.isSafeInteger(since)) {
    throw new Error('since takes the cursor a previous item_list returned.');
  }
  const rows = service.peek((bot) =>
    bot.commitments
      .filter(
        (item) =>
          (input.status === undefined || item.status === input.status) &&
          (since === undefined || item.changedAt > since),
      )
      .map((item) => ({
        id: item.commitmentId,
        title: item.title,
        status: item.status,
        revision: item.revision,
        preview: item.preview,
        criteria: item.criteria,
        ...(item.blocker && { blocker: item.blocker.text }),
        outputs: bot.outputs.flatMap(({ ref, commitmentId, title }) =>
          commitmentId === item.commitmentId && ref.kind === 'library'
            ? [{ title, artifactId: ref.artifactId, version: ref.version }]
            : [],
        ),
        changedAt: item.changedAt,
      })),
  );
  rows.sort((left, right) => right.changedAt - left.changedAt);
  const cursor = Math.max(since ?? 0, ...rows.map((row) => row.changedAt));
  return { items: rows, cursor: String(cursor) };
}
