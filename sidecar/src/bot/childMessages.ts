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
// never sends it twice. An answer to an open native question goes in place,
// under the same record, so a repeated call never answers it twice.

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
  const kind = questionKind(context, chat, questionId);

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
  const reply = (state: BotReceiptState, question?: 'answered' | 'stale', next?: string) => ({
    chat,
    deliveryId,
    state,
    ...(question && { question }),
    ...(next && { next }),
  });
  // Another call is handing it over, or recovery will settle it.
  if (!created) return reply(intent.state);
  if (kind === 'native' && (await answeredInPlace(context, key, chat, questionId, text)))
    return reply('delivered', 'answered');
  // A native question nothing waits on any more gets its answer as a framed message.
  const question = kind && ({ native: 'stale', ask: 'answered' } as const)[kind];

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
    return reply(
      state,
      question,
      `${chat} is mid-turn. Wait for its report, or send again with now: true.`,
    );
  return reply(state, question);
}

/** Answers a child's native question in place, under the record its call reserved. */
async function answeredInPlace(
  { service, decisions }: ChildMessageContext,
  key: Pick<BotIntent, 'actionId' | 'fingerprint'>,
  chat: string,
  questionId: string | undefined,
  text: string,
): Promise<boolean> {
  if (questionId === undefined || !decisions?.answerQuestion(chat, questionId, text)) return false;
  await service.recordEffect(key, 'queued', 'delivered');
  return true;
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

/**
 * Whether Bot last handed `chat` work, its brief or a message that arrived,
 * and the child has called none of its tools since. Read from the store, so a
 * crash cannot hide it: the child's turn may have ended without a report.
 */
export function awaitsReport(intents: readonly BotIntent[], chat: string): boolean {
  const own = `child:${chat}:`;
  const last = intents.findLast(
    ({ actionId, child, destination, state }) =>
      child?.appSessionId === chat ||
      actionId.startsWith(own) ||
      (actionId.startsWith(`${ACTION}:`) &&
        objectValue(destination)?.chat === chat &&
        (state === 'delivered' || state === 'unknown')),
  );
  return last !== undefined && !last.actionId.startsWith(own);
}
