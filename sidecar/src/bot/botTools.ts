import { createHash, randomUUID } from 'node:crypto';
import type { BotEvidenceKind } from '@droidex/protocol';
import type { BotToolHandler } from './botMcpServer.js';
import type { BotService } from './BotService.js';
import type { BotCommitment } from './botStore.js';
import type { BotChildLauncher, ChildStartInput } from './childLaunch.js';
import { messageChild, type ChildMessageContext, type ChildMessageInput } from './childMessages.js';
import type { BotDecisions } from './decisions.js';
import type { BotWatches, PrStatusInput, WatchCancelInput, WatchSetInput } from './watches.js';

// Home's tool handlers. Inputs arrive already checked against the declarations
// in botMcpServer.ts; a handler checks authority and state, then acts through
// BotService. A refusal is one sentence that names the fix.

export interface HomeToolContext {
  service: BotService;
  children?: BotChildLauncher;
  /** Where chat_message delivers, and the decisions an answer must never settle. */
  host?: ChildMessageContext['host'];
  decisions?: BotDecisions;
  watches?: BotWatches;
  /** Throws when the calling segment is no longer Home's active one. */
  requireCurrent: () => void;
  /**
   * The Home turn calling: its delivery, so a call the model repeats in that
   * turn is one effect, and the user message it answers.
   */
  turn: () => { deliveryId: string; sourceMessageId?: string } | undefined;
}

interface CriterionInput {
  text: string;
  evidence: BotEvidenceKind;
}

interface ItemSaveInput {
  id?: string;
  title: string;
  goal: string;
  scope: string;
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

const CLOSED = new Set<BotCommitment['status']>(['verified', 'failed', 'cancelled']);

export function homeToolHandlers(context: HomeToolContext): Record<string, BotToolHandler> {
  return {
    item_save: (input) => saveItem(context, input as unknown as ItemSaveInput),
    item_list: (input) => Promise.resolve(listItems(context, input as ItemListInput)),
    chat_start: (input) => startChild(context, input as unknown as ChildStartInput),
    chat_list: (input) => Promise.resolve(listChildren(context, input.commitmentId)),
    chat_read: (input) => Promise.resolve(readChild(context, input.chat)),
    chat_message: (input) => sendToChild(context, input as unknown as ChildMessageInput),
    chat_stop: (input) => stopChild(context, input.chat),
    pr_status: (input) => readPrStatusTool(context, input as unknown as PrStatusInput),
    watch_set: (input) => setWatchTool(context, input as unknown as WatchSetInput),
    watch_cancel: (input) => cancelWatchTool(context, input as unknown as WatchCancelInput),
    ask_user: (input) => askUser(context, input as unknown as AskUserInput),
  };
}

async function readPrStatusTool(context: HomeToolContext, input: PrStatusInput) {
  context.requireCurrent();
  if (!context.watches) throw new Error('Pull request status is unavailable.');
  return context.watches.prStatus(input, context.requireCurrent);
}

async function setWatchTool(context: HomeToolContext, input: WatchSetInput) {
  context.requireCurrent();
  const turn = context.turn();
  if (!context.watches || !turn) throw new Error('Set a watch from an active Home turn.');
  return context.watches.setWatch(input, () => {
    context.requireCurrent();
    if (context.turn()?.deliveryId !== turn.deliveryId) {
      throw new Error('The Home turn ended before the watch was saved.');
    }
  });
}

async function cancelWatchTool(context: HomeToolContext, input: WatchCancelInput) {
  context.requireCurrent();
  if (!context.watches) throw new Error('Watch controls are unavailable.');
  return context.watches.cancelWatch(input, context.requireCurrent);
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

/** Opens one decision per question; the user's answers come back to Home as inbox items. */
async function askUser(context: HomeToolContext, input: AskUserInput) {
  const { service, requireCurrent } = context;
  requireCurrent();
  const turn = context.turn();
  if (!turn) throw new Error('Ask the user from an active Home turn.');
  const decisionIds: string[] = [];
  for (const { commitmentId, question, options, recommendation } of input.items) {
    const commitment = service.peek(({ commitments }) =>
      commitments.find((item) => item.commitmentId === commitmentId),
    );
    if (!commitment || CLOSED.has(commitment.status))
      throw new Error(`Ask about an open commitment from item_list; ${commitmentId} is not one.`);
    const digest = createHash('sha256')
      .update(JSON.stringify([turn.deliveryId, commitmentId, question]))
      .digest('hex');
    const decision = await service.openDecision(
      {
        id: `d_${digest.slice(0, 32)}`,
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

async function startChild(context: HomeToolContext, input: ChildStartInput) {
  const { requireCurrent, children } = context;
  requireCurrent();
  const turn = context.turn();
  if (!children || !turn) throw new Error('Start a child from an active Home turn.');
  return children.start(input, () => {
    requireCurrent();
    if (context.turn()?.deliveryId !== turn.deliveryId)
      throw new Error('The Home turn ended before the child was reserved.');
  });
}

async function stopChild(context: HomeToolContext, chat: unknown) {
  const { requireCurrent, children } = context;
  requireCurrent();
  if (!children) throw new Error('Child controls are unavailable.');
  if (typeof chat !== 'string') throw new Error('Choose an owned child from chat_list.');
  return children.stop(chat, requireCurrent);
}

function listChildren({ service, requireCurrent }: HomeToolContext, commitmentId: unknown) {
  requireCurrent();
  return service.peek(({ intents }) =>
    intents.flatMap(({ child, state }) =>
      child && (commitmentId === undefined || child.commitmentId === commitmentId)
        ? [
            {
              chat: child.appSessionId,
              title: child.title,
              commitmentId: child.commitmentId,
              kind: child.kind,
              workspace: child.workspaceGrant,
              settings: child.settings,
              branch: child.workspace.branch,
              delivery: state,
            },
          ]
        : [],
    ),
  );
}

function readChild({ service, requireCurrent }: HomeToolContext, chat: unknown) {
  requireCurrent();
  const intent = service.peek(({ intents }) =>
    intents.find(({ child }) => child?.appSessionId === chat),
  );
  const child = intent?.child;
  if (!child) throw new Error('Choose an owned child from chat_list.');
  return {
    chat: child.appSessionId,
    title: child.title,
    commitmentId: child.commitmentId,
    kind: child.kind,
    workspace: child.workspaceGrant,
    depth: child.depth,
    brief: child.brief,
    doneWhen: child.doneWhen,
    route: child.route,
    settings: child.settings,
    branch: child.workspace.branch,
    delivery: intent.state,
  };
}

function newCriterion({ text, evidence }: CriterionInput, afterDispatch: boolean): Criterion {
  return {
    id: `k_${randomUUID().slice(0, 8)}`,
    text,
    evidence,
    state: 'missing',
    ...(afterDispatch && { addedAfterDispatch: true as const }),
  };
}

/** Keeps each unchanged criterion with its evidence. Once work started, criteria are only added to. */
function reviseCriteria(current: BotCommitment, inputs: readonly CriterionInput[]): Criterion[] {
  const frozen = current.criteriaFrozenAt !== undefined;
  const unused = [...current.criteria];
  const criteria = inputs.map((input) => {
    const index = unused.findIndex(
      ({ text, evidence }) => text === input.text && evidence === input.evidence,
    );
    if (index === -1) return newCriterion(input, frozen);
    return unused.splice(index, 1)[0];
  });
  if (frozen && unused.length > 0) {
    throw new Error(
      'Criteria are fixed once work starts: add criteria, or ask the user with ask_user before dropping or changing one.',
    );
  }
  return criteria;
}

async function saveItem(context: HomeToolContext, input: ItemSaveInput) {
  const { service, requireCurrent } = context;
  requireCurrent();
  const now = Date.now();
  const { title, goal, scope } = input;
  if (input.id === undefined) {
    const turn = context.turn();
    const sourceMessageId = turn?.sourceMessageId;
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
    );
    return savedResult(service, commitmentId);
  }

  const id = input.id;
  const current = service.readRecord().commitments.find((item) => item.commitmentId === id);
  if (!current) throw new Error(`There is no commitment ${id}; item_list shows yours.`);
  if (input.expectedRevision === undefined) {
    throw new Error(`Pass expectedRevision from item_list to revise ${id}.`);
  }
  if (CLOSED.has(current.status)) {
    throw new Error(`${id} is ${current.status}; save a new commitment for new work.`);
  }
  const criteria = reviseCriteria(current, input.criteria);
  requireCurrent();
  await service.saveCommitment(input.expectedRevision, {
    ...current,
    title,
    goal,
    scope,
    criteria,
    changedAt: now,
  });
  return savedResult(service, id);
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
        criteria: item.criteria.map(({ id, text, evidence, state }) => ({
          id,
          text,
          evidence,
          state,
        })),
        ...(item.blocker && { blocker: item.blocker.text }),
        changedAt: item.changedAt,
      })),
  );
  rows.sort((left, right) => right.changedAt - left.changedAt);
  const cursor = Math.max(since ?? 0, ...rows.map((row) => row.changedAt));
  return { items: rows, cursor: String(cursor) };
}
