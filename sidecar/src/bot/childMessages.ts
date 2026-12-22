import { createHash, randomUUID } from 'node:crypto';
import type { BotReceiptState } from '@droidex/protocol';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { objectValue } from '../values.js';
import { botAnswerDeliveryId } from './answeredBy.js';
import { childMessage } from './botGuidance.js';
import type { BotHomeHost } from './BotRuntime.js';
import type { BotService } from './BotService.js';
import {
  activeChild,
  chatProvider,
  COALESCE_MS,
  type BotChildLaunch,
  type BotIntent,
} from './botStore.js';
import { requireChildDispatch, requireChildScope } from './childScope.js';
import { applyPendingSettings, type ChildSettingsHost } from './childSettings.js';
import type { BotDecisions } from './decisions.js';

// chat_message: Home's message to its child, recorded before the runtime gets
// it and settled from the receipt, so a crash reconciles it by deliveryId and
// never sends it twice. A question takes one answer, whichever turn sends it:
// in place while its native callback waits, otherwise as a framed message.

const ACTION = 'chat_message';

/** Names a fix for the chat's own pull request, which DROIDEX hands over by itself. */
export const FIX_ACTION = 'pr_fix';

/** Messages and fixes whose hand-over has started and whose receipt is not saved yet, by actionId. */
const handingOver = new WeakMap<BotService, Set<string>>();

export function handoversOf(service: BotService): Set<string> {
  let started = handingOver.get(service);
  if (!started) handingOver.set(service, (started = new Set()));
  return started;
}

export interface ChildMessageInput {
  chat: string;
  text: string;
  questionId?: string;
  now?: boolean;
}

export interface ChildMessageContext {
  service: BotService;
  host: ChildSettingsHost & Pick<BotHomeHost, 'deliver' | 'reconcile' | 'interrupt'>;
  decisions?: BotDecisions;
  requireCurrent: () => void;
}

/** The question id a child's `ask` call returned; childTools hands it out. */
export function askQuestionId(actionId: string): string {
  return `q_${createHash('sha256').update(actionId).digest('hex').slice(0, 32)}`;
}

function isAskFrom(intents: readonly BotIntent[], chat: string, questionId: string): boolean {
  return intents.some(
    ({ actionId }) =>
      actionId.startsWith(`child:${chat}:`) &&
      actionId.includes(':ask:') &&
      askQuestionId(actionId) === questionId,
  );
}

/** Which of `chat`'s questions this is: a native one it asked this run, or its own `ask`. */
function questionKind(
  { service, decisions }: ChildMessageContext,
  chat: string,
  questionId: string | undefined,
): 'native' | 'ask' | undefined {
  if (questionId === undefined) return undefined;
  if (decisions?.isNativeQuestion(chat, questionId)) return 'native';
  if (service.peek(({ intents }) => isAskFrom(intents, chat, questionId))) return 'ask';
  throw new Error(
    `${questionId} is not a question ${chat} asked. Name the chat that asked it, or send without questionId.`,
  );
}

/** A question takes one answer: refused when another call's answer arrived or may have. */
function requireUnanswered(
  intents: readonly BotIntent[],
  chat: string,
  questionId: string,
  ownActionId: string,
): void {
  const answer = intents.find(({ actionId, destination, state }) => {
    const sent = objectValue(destination);
    return (
      actionId.startsWith(`${ACTION}:`) &&
      actionId !== ownActionId &&
      sent?.chat === chat &&
      sent.questionId === questionId &&
      state !== 'not-delivered' &&
      state !== 'cancelled'
    );
  });
  if (answer)
    throw new Error(
      `${questionId} already has an answer (${answer.state}). Read ${chat} with chat_read, and send without questionId to add to it.`,
    );
}

/**
 * Checked again at every hand-over: the user may have stopped the child,
 * revoked its workspace or login, or paused or closed its commitment.
 */
export function requireBinding(service: BotService, chat: string, epoch: number): void {
  service.peek((bot) => {
    const current = activeChild(bot, chat);
    if (current?.epoch !== epoch) throw new Error(`${chat} was stopped; nothing was sent.`);
    requireChildScope(bot, current);
    requireChildDispatch(bot, current);
  });
}

/** Records a message before it is handed over, under a key its turn's repeated call finds again. */
async function reserveMessage(
  service: BotService,
  turnKey: string,
  { chat, text, questionId, now = false }: ChildMessageInput,
  { commitmentId, native }: { commitmentId: string; native: boolean },
  requireBound: () => void,
) {
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([chat, text, questionId ?? null, now]))
    .digest('hex');
  const key = { actionId: `${turnKey}:${fingerprint}`, fingerprint };
  const generation = service.peek(({ home }) => home.generation);
  const reserved = await service.reserveEffect(
    key,
    {
      chat,
      commitmentId,
      deliveryId: questionId ? botAnswerDeliveryId(generation) : randomUUID(),
      ...(questionId !== undefined && { questionId, native }),
    },
    () => {
      requireBound();
      if (questionId !== undefined)
        service.peek(({ intents }) => {
          requireUnanswered(intents, chat, questionId, key.actionId);
        });
    },
  );
  return { key, ...reserved };
}

/** `turnId` is the calling Home turn's delivery, so a call it repeats is one message. */
export async function messageChild(
  context: ChildMessageContext,
  turnId: string,
  input: ChildMessageInput,
) {
  const { service, host, requireCurrent } = context;
  const { chat, text, questionId } = input;
  requireCurrent();
  const child = service.peek((bot) => activeChild(bot, chat));
  if (!child) throw new Error('Message an unstopped child from chat_list.');
  const requireBound = () => {
    requireCurrent();
    requireBinding(service, chat, child.epoch);
  };
  const kind = questionKind(context, chat, questionId);
  const { commitmentId } = child;
  const { key, intent, created } = await reserveMessage(
    service,
    `${ACTION}:${turnId}`,
    input,
    { commitmentId, native: kind === 'native' },
    requireBound,
  );
  const deliveryId = String(objectValue(intent.destination)?.deliveryId);
  const reply = (state: BotReceiptState, question?: 'answered' | 'stale', next?: string) => ({
    chat,
    deliveryId,
    state,
    ...(question && { question }),
    ...(next && { next }),
  });
  // Another call is handing it over, or recovery will settle it.
  if (!created) return reply(intent.state);
  const isCurrent = () => {
    try {
      requireBound();
      return true;
    } catch {
      return false;
    }
  };
  if (!isCurrent()) {
    await service.recordEffect(key, 'queued', 'cancelled');
    return reply('cancelled');
  }
  const sent = { commitmentId, chat, kind: kind ? 'answer' : 'message', text } as const;
  // From here the child's turn may report before the receipt is saved, and that report answers this message.
  const started = handoversOf(service);
  started.add(key.actionId);
  try {
    if (kind === 'native' && (await answeredInPlace(context, input, deliveryId, isCurrent))) {
      await service.recordEffect(key, 'queued', 'delivered', 'answered-in-place', sent);
      return reply('delivered', 'answered');
    }
    // A native question nothing waits on any more gets its answer as a framed message.
    const question = kind && ({ native: 'stale', ask: 'answered' } as const)[kind];

    const prompt = childMessage(text, questionId);
    let receipt = await deliver(service, host, chat, prompt, isCurrent, deliveryId);
    if (receipt.status === 'busy' && input.now === true && isCurrent()) {
      // The turn being interrupted may report on its way out; that report answers the earlier message.
      started.delete(key.actionId);
      await host.interrupt(chat);
      started.add(key.actionId);
      receipt = await deliver(service, host, chat, prompt, isCurrent, deliveryId);
    }
    const state = await receiptState(host, child, deliveryId, receipt);
    // A message that surely did not arrive answers no report, even one sent while its receipt is saved.
    if (state === 'not-delivered' || state === 'cancelled') started.delete(key.actionId);
    await service.recordEffect(key, 'queued', state, undefined, sent);
    if (state === 'not-delivered' && receipt.status === 'busy')
      return reply(
        state,
        question,
        `${chat} is mid-turn. Wait for its report, or send again with now: true.`,
      );
    if (receipt.status === 'unavailable') return reply(state, question, receipt.error);
    return reply(state, question);
  } finally {
    started.delete(key.actionId);
  }
}

/** Answers a native question in place while its callback still waits, as one delivery its history records. */
async function answeredInPlace(
  { decisions }: ChildMessageContext,
  { chat, text, questionId }: ChildMessageInput,
  deliveryId: string,
  isCurrent: () => boolean,
): Promise<boolean> {
  return (
    questionId !== undefined &&
    (await decisions?.answerQuestion(chat, questionId, text, deliveryId, isCurrent)) === true
  );
}

/** Hands `chat` a prompt, once it runs on the settings Bot last asked for. */
export async function deliver(
  service: BotService,
  host: ChildSettingsHost & Pick<BotHomeHost, 'deliver'>,
  chat: string,
  prompt: string,
  isCurrent: () => boolean,
  deliveryId: string,
): Promise<AutomationDeliveryReceipt> {
  try {
    return await host.deliver(chat, prompt, isCurrent, deliveryId, async () => {
      const refusal = await applyPendingSettings(service, host, chat, isCurrent);
      return (
        refusal &&
        `${chat} did not take the settings you asked for (${refusal}). It stays on what it runs on, so send again to go on with that.`
      );
    });
  } catch (error) {
    // A hand-over that throws may have reached the runtime, so its transcript decides.
    return { status: 'unknown', error: error instanceof Error ? error.message : String(error) };
  }
}

export async function receiptState(
  host: Pick<BotHomeHost, 'reconcile'>,
  { appSessionId, settings }: BotChildLaunch,
  deliveryId: string,
  receipt: AutomationDeliveryReceipt,
): Promise<'delivered' | 'not-delivered' | 'unknown' | 'cancelled'> {
  switch (receipt.status) {
    case 'accepted':
      return 'delivered';
    case 'cancelled':
      return 'cancelled';
    case 'busy':
    case 'unavailable':
      return 'not-delivered';
    case 'unknown':
      return host.reconcile(appSessionId, deliveryId, settings.login.provider);
  }
}

/**
 * At boot: settles each message a crash left between its intent and its
 * receipt, by the child's transcript. Nothing is resent; Home hears of any
 * message that did not surely arrive.
 */
export async function recoverChildMessages(
  service: BotService,
  host: Pick<BotHomeHost, 'reconcile'>,
): Promise<void> {
  const pending = service.peek(({ intents }) =>
    intents.filter(
      ({ actionId, state }) => actionId.startsWith(`${ACTION}:`) && state === 'queued',
    ),
  );
  for (const intent of pending) {
    const destination = objectValue(intent.destination);
    const { chat, deliveryId, commitmentId, native } = destination ?? {};
    if (typeof chat !== 'string' || typeof deliveryId !== 'string') continue;
    const provider = service.peek((bot) => chatProvider(bot, chat));
    const reconciled = await host.reconcile(chat, deliveryId, provider);
    // A chat with no transcript of its own (Droid) cannot show that an in-place answer never landed.
    const found = native === true && reconciled !== 'delivered' ? 'unknown' : reconciled;
    if (found !== 'delivered' && service.peek((bot) => activeChild(bot, chat))) {
      await service.queueInboxItem(
        {
          source: 'child',
          key: `message:${deliveryId}`,
          ...(typeof commitmentId === 'string' && { commitmentId }),
          text: `Your message to ${chat} ${found === 'unknown' ? 'may not have arrived' : 'did not arrive'} before DROIDEX stopped, and it was not resent. Check it with chat_read and send it again if it still matters.`,
        },
        Date.now() + COALESCE_MS,
      );
    }
    await service.recordEffect(intent, 'queued', found);
  }
}

/**
 * The brief or message Bot last handed `chat`, which its next report answers.
 * A message whose hand-over has started counts: its receipt is saved only
 * after the child's turn may have started reporting. One merely reserved does
 * not, so the turn it interrupts cannot report against it.
 */
export function lastDelivery(service: BotService, chat: string): BotIntent | undefined {
  const started = handingOver.get(service);
  return service.peek(({ intents }) =>
    intents.findLast(
      (intent) =>
        isDeliveryTo(intent, chat) ||
        (intent.state === 'queued' && started?.has(intent.actionId) && isMessageTo(intent, chat)),
    ),
  );
}

function isMessageTo({ actionId, destination }: BotIntent, chat: string): boolean {
  const isMessage = actionId.startsWith(`${ACTION}:`) || actionId.startsWith(`${FIX_ACTION}:`);
  return isMessage && objectValue(destination)?.chat === chat;
}

function isDeliveryTo(intent: BotIntent, chat: string): boolean {
  return (
    intent.child?.appSessionId === chat ||
    (isMessageTo(intent, chat) && (intent.state === 'delivered' || intent.state === 'unknown'))
  );
}

/**
 * The brief or arrived message Bot last handed `chat`, when no report answers
 * it. Read from the store, so a crash cannot hide it: the child's turn may have
 * ended without a report. A report answers the delivery it recorded, so one the
 * interrupted turn sent on its way out does not answer its replacement.
 */
export function awaitedDelivery(
  intents: readonly BotIntent[],
  chat: string,
): BotIntent | undefined {
  const last = intents.findLast((intent) => isDeliveryTo(intent, chat));
  return last && !isAnswered(intents, chat, last.actionId) ? last : undefined;
}

/** Whether a report of `chat` answers this delivery. */
export function isAnswered(
  intents: readonly BotIntent[],
  chat: string,
  deliveryActionId: string,
): boolean {
  return intents.some(
    ({ actionId, destination }) =>
      actionId.startsWith(`child:${chat}:`) &&
      actionId.includes(':report:') &&
      objectValue(destination)?.answers === deliveryActionId,
  );
}

/** The id of the question from `chat` that Bot has not answered: the last thing between them. */
export function openQuestion(intents: readonly BotIntent[], chat: string): string | undefined {
  const native = `question:${chat}:`;
  const isAsk = (actionId: string) =>
    actionId.startsWith(`child:${chat}:`) && actionId.includes(':ask:');
  const last = intents.findLast(
    (intent) =>
      isDeliveryTo(intent, chat) || intent.actionId.startsWith(native) || isAsk(intent.actionId),
  )?.actionId;
  if (last?.startsWith(native)) return last.slice(native.length);
  return last !== undefined && isAsk(last) ? askQuestionId(last) : undefined;
}
