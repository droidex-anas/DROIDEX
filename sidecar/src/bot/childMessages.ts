import { createHash, randomUUID } from 'node:crypto';
import type { BotReceiptState } from '@droidex/protocol';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { objectValue } from '../values.js';
import { botAnswerDeliveryId } from './answeredBy.js';
import { childMessage } from './botGuidance.js';
import type { BotHomeHost } from './BotRuntime.js';
import type { BotService } from './BotService.js';
import { activeChild, type BotIntent } from './botStore.js';
import type { BotDecisions } from './decisions.js';

// chat_message: Home's message to its child, recorded before the runtime gets
// it and settled from the receipt, so a crash reconciles it by deliveryId and
// never sends it twice. An answer to an open native question goes in place.

const ACTION = 'chat_message';
const COALESCE_MS = 500;

export interface ChildMessageInput {
  chat: string;
  text: string;
  questionId?: string;
  now?: boolean;
}

export interface ChildMessageContext {
  service: BotService;
  host: Pick<BotHomeHost, 'deliver' | 'reconcile' | 'interrupt'>;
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

/**
 * Answers in place when the child's native question still waits. Otherwise
 * the answer goes as a framed message: `answered` for the child's own `ask`,
 * `stale` for a question nothing waits on any more.
 */
function answer(
  { service, decisions }: ChildMessageContext,
  chat: string,
  questionId: string,
  text: string,
): 'in-place' | 'answered' | 'stale' {
  if (decisions?.answerQuestion(chat, questionId, text) === 'answered') return 'in-place';
  return service.peek(({ intents }) => isAskFrom(intents, chat, questionId)) ? 'answered' : 'stale';
}

/** `turnId` is the calling Home turn's delivery, so a call it repeats is one message. */
export async function messageChild(
  context: ChildMessageContext,
  turnId: string,
  input: ChildMessageInput,
) {
  const { service, host, requireCurrent } = context;
  const { chat, text, questionId, now = false } = input;
  requireCurrent();
  const child = service.peek((bot) => activeChild(bot, chat));
  if (!child) throw new Error('Message an unstopped child from chat_list.');
  const outcome = questionId === undefined ? undefined : answer(context, chat, questionId, text);
  if (outcome === 'in-place') return { chat, state: 'delivered', question: 'answered' };
  const question = outcome;

  const requireBinding = () => {
    requireCurrent();
    if (service.peek((bot) => activeChild(bot, chat))?.epoch !== child.epoch)
      throw new Error(`${chat} was stopped; nothing was sent.`);
  };
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([chat, text, questionId ?? null, now]))
    .digest('hex');
  const key = { actionId: `${ACTION}:${turnId}:${fingerprint}`, fingerprint };
  const generation = service.peek(({ home }) => home.generation);
  const { intent, created } = await service.reserveEffect(
    key,
    {
      chat,
      commitmentId: child.commitmentId,
      deliveryId: questionId ? botAnswerDeliveryId(generation) : randomUUID(),
    },
    requireBinding,
  );
  const deliveryId = String(objectValue(intent.destination)?.deliveryId);
  const reply = (state: BotReceiptState, next?: string) => ({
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
      requireBinding();
      return true;
    } catch {
      return false;
    }
  };
  const prompt = childMessage(text, questionId);
  let receipt = await deliver(host, chat, prompt, isCurrent, deliveryId);
  if (receipt.status === 'busy' && now && isCurrent()) {
    await host.interrupt(chat);
    receipt = await deliver(host, chat, prompt, isCurrent, deliveryId);
  }
  const state = await receiptState(host, chat, deliveryId, receipt);
  await service.recordEffect(key, 'queued', state);
  if (state === 'not-delivered' && receipt.status === 'busy')
    return reply(state, `${chat} is mid-turn. Wait for its report, or send again with now: true.`);
  return reply(state);
}

async function deliver(
  host: ChildMessageContext['host'],
  chat: string,
  prompt: string,
  isCurrent: () => boolean,
  deliveryId: string,
): Promise<AutomationDeliveryReceipt> {
  try {
    return await host.deliver(chat, prompt, isCurrent, deliveryId);
  } catch (error) {
    // A hand-over that throws may have reached the runtime, so its transcript decides.
    return { status: 'unknown', error: error instanceof Error ? error.message : String(error) };
  }
}

async function receiptState(
  host: ChildMessageContext['host'],
  chat: string,
  deliveryId: string,
  receipt: AutomationDeliveryReceipt,
): Promise<Exclude<BotReceiptState, 'queued'>> {
  switch (receipt.status) {
    case 'accepted':
      return 'delivered';
    case 'cancelled':
      return 'cancelled';
    case 'busy':
    case 'unavailable':
      return 'not-delivered';
    case 'unknown':
      return host.reconcile(chat, deliveryId);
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
    const { chat, deliveryId, commitmentId } = destination ?? {};
    if (typeof chat !== 'string' || typeof deliveryId !== 'string') continue;
    const found = await host.reconcile(chat, deliveryId);
    if (found !== 'delivered') {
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
