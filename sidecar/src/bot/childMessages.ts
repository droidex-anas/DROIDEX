import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { BotReceiptState } from '@droidex/protocol';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { objectValue } from '../values.js';
import { botAnswerDeliveryId } from './answeredBy.js';
import { childMessage } from './botGuidance.js';
import { atWork, explainAdmissionRefusal, refusalText } from './botRouter.js';
import type { BotHomeHost } from './BotRuntime.js';
import type { BotService } from './BotService.js';
import {
  activeChild,
  chatProvider,
  COALESCE_MS,
  type BotChildLaunch,
  type BotIntent,
} from './botStore.js';
import { askQuestionId, handoversOf, lastDelivery, MESSAGE_ACTION } from './childDeliveries.js';
import { requireChildDispatch, requireChildScope } from './childScope.js';
import { applyPendingSettings, type ChildSettingsHost } from './childSettings.js';
import type { BotDecisions } from './decisions.js';
import { homeModelPool } from './homeSwitch.js';

// chat_message: Home's message to its child, recorded before the runtime gets
// it and settled from the receipt, so a crash reconciles it by deliveryId and
// never sends it twice. A question takes one answer, whichever turn sends it:
// in place while its native callback waits, otherwise as a framed message.

export interface ChildMessageInput {
  chat: string;
  text: string;
  questionId?: string;
  now?: boolean;
}

export interface ChildMessageContext {
  service: BotService;
  host: ChildSettingsHost &
    Pick<BotHomeHost, 'deliver' | 'reconcile' | 'interrupt' | 'loginStatus'>;
  decisions?: BotDecisions;
  requireCurrent: () => void;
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
      actionId.startsWith(`${MESSAGE_ACTION}:`) &&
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
    `${MESSAGE_ACTION}:${turnId}`,
    input,
    { commitmentId, native: kind === 'native' },
    requireBound,
  );
  const deliveryId = String(objectValue(intent.destination)?.deliveryId);
  const reply = (state: BotReceiptState, question?: 'answered' | 'stale', next?: string) => ({
    chat,
    deliveryId,
    state,
    ...(question && state === 'delivered' && { question }),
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
  const sent = {
    commitmentId,
    chat,
    at: Date.now(),
    kind: kind ? 'answer' : 'message',
    text,
    preview: atWork(child),
  } as const;
  const started = handoversOf(service);
  try {
    if (kind === 'native') {
      // The turn goes on with the answer, and may report on it before the receipt is saved.
      started.add(key.actionId);
      if (await answeredInPlace(context, input, deliveryId, isCurrent)) {
        await service.recordEffect(key, 'queued', 'delivered', 'answered-in-place', sent);
        return reply('delivered', 'answered');
      }
      started.delete(key.actionId);
    }
    // A native question nothing waits on any more gets its answer as a framed message.
    const question = kind && ({ native: 'stale', ask: 'answered' } as const)[kind];

    // One turn is admitted once for the model that runs it, and before a running one is cut short for it.
    let admittedModel: string | null | undefined;
    const nextModel = () =>
      service.peek((bot) => nextSettings(activeChild(bot, chat))?.modelId ?? null);
    const admit = async () => {
      // The model can change while its account is read, as when the user edits Delegation.
      for (;;) {
        const modelId = nextModel();
        if (modelId === admittedModel) return undefined;
        const refusal = await refuseTurn(service, host, chat);
        if (refusal !== undefined) return `${refusal} ${NO_ROOM}`;
        admittedModel = modelId;
      }
    };
    const send = () =>
      deliver(service, host, {
        chat,
        prompt: childMessage(text, questionId),
        actionId: key.actionId,
        deliveryId,
        isCurrent,
        admit,
      });
    let receipt = await send();
    // A child that has just asked is still ending its turn, so its answer waits for that.
    const answerBy = Date.now() + ANSWER_WAIT_MS;
    const isEnding = () => receipt.status === 'busy' && receipt.retryOn === 'target';
    while (isEnding() && kind === 'ask' && !input.now && Date.now() < answerBy) {
      await delay(250);
      receipt = await send();
    }
    if (receipt.status === 'busy' && input.now === true && isCurrent()) {
      const running = lastDelivery(service, chat)?.actionId;
      const refusal = await admit();
      if (refusal !== undefined) receipt = { status: 'unavailable', error: refusal };
      else if (isCurrent()) {
        // Its turn may have ended meanwhile and a fix begun, which this message does not cut short.
        if (lastDelivery(service, chat)?.actionId === running) await host.interrupt(chat);
        receipt = await send();
      }
    }
    const state = await receiptState(host, child, deliveryId, receipt);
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

/** How long Bot's own turn can wait on a child to end its. */
const ANSWER_WAIT_MS = 30_000;

const NO_ROOM =
  'Nothing was sent. Come back to it with watch_set, or stop this child and start the work on another account.';

/** What a child's next turn runs on: what Bot asked for last, once the chat takes it. */
function nextSettings(child: BotChildLaunch | undefined) {
  return (child?.pending ?? child)?.settings;
}

/** Why the account `chat` runs on takes no further turn now, or undefined once it has admitted one. */
export async function refuseTurn(
  service: BotService,
  host: Pick<BotHomeHost, 'loginStatus'>,
  chat: string,
): Promise<string | undefined> {
  const child = service.peek((bot) => activeChild(bot, chat));
  const settings = nextSettings(child);
  if (!child || !settings) return `${chat} was stopped.`;
  const { login, modelId } = settings;
  // A child moved to another model may draw on another pool than its launch did.
  const pool = (await homeModelPool(host, settings)) ?? child.pool;
  const outcome = await service.admit(login, { pool });
  if (outcome === 'admitted') return undefined;
  return refusalText(await explainAdmissionRefusal(service, { login, modelId, pool }, outcome));
}

interface ChildDelivery {
  chat: string;
  prompt: string;
  /** Its recorded intent, which the child's next report answers. */
  actionId: string;
  deliveryId: string;
  isCurrent: () => boolean;
  admit?: () => Promise<string | undefined>;
}

/**
 * Hands `chat` a prompt, once it runs on the settings Bot last asked for and
 * `admit` has nothing against it. The caller lets go of the handover it starts
 * once the receipt is saved.
 */
export async function deliver(
  service: BotService,
  host: ChildSettingsHost & Pick<BotHomeHost, 'deliver'>,
  { chat, prompt, actionId, deliveryId, isCurrent, admit }: ChildDelivery,
): Promise<AutomationDeliveryReceipt> {
  const started = handoversOf(service);
  try {
    const receipt = await host.deliver(chat, prompt, isCurrent, deliveryId, async () => {
      const refusal = await applyPendingSettings(service, host, chat, isCurrent);
      if (refusal !== undefined)
        return `${chat} did not take the settings you asked for (${refusal}). It stays on what it runs on, so send again to go on with that.`;
      const full = await admit?.();
      if (full !== undefined) return full;
      await service.startHandover(actionId);
      // The turn that takes it may report before the receipt is saved. Until now a report was an earlier turn's.
      started.add(actionId);
      return undefined;
    });
    if (receipt.status !== 'accepted' && receipt.status !== 'unknown') started.delete(actionId);
    return receipt;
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
      ({ actionId, state }) => actionId.startsWith(`${MESSAGE_ACTION}:`) && state === 'queued',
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
