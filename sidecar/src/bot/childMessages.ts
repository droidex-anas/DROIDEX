import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { BotReceiptState } from '@droidex/protocol';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { errMsg } from '../errors.js';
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
  type BotInboxItem,
  type BotIntent,
} from './botStore.js';
import {
  askQuestionId,
  handoversOf,
  lastDelivery,
  MESSAGE_ACTION,
  type MESSAGE_TIMES,
  newsIn,
} from './childDeliveries.js';
import { requireChildDispatch, requireChildScope } from './childScope.js';
import { applyPendingSettings, type ChildSettingsHost } from './childSettings.js';
import type { BotDecisions } from './decisions.js';
import { homeModelPool } from './homeSwitch.js';
import { isWorkerAnswer } from './workerAsks.js';

// chat_message: Home's message to its child, recorded before the runtime gets
// it and settled from the receipt, so a crash reconciles it by deliveryId and
// never sends it twice. A child at work takes it in its running turn or after
// it, which can outlast Home's own turn, so Home then hears only if it does not
// arrive. A question takes one answer, whichever turn sends it: in place while
// its native callback waits, otherwise as a framed message.

export interface ChildMessageInput {
  chat: string;
  text: string;
  questionId?: string;
  when?: (typeof MESSAGE_TIMES)[number];
}

export interface ChildMessageContext {
  service: BotService;
  host: ChildSettingsHost &
    Pick<
      BotHomeHost,
      'deliver' | 'steer' | 'stopCount' | 'reconcile' | 'interrupt' | 'loginStatus'
    >;
  decisions?: BotDecisions;
  requireCurrent: () => void;
  /** The agent that `chat` helps sends this, not Home. */
  byOwner?: true;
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
  { chat, text, questionId, when = 'next-step' }: ChildMessageInput,
  sent: { commitmentId: string; native?: boolean; byOwner?: true; news?: string[] },
  requireBound: () => void,
) {
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([chat, text, questionId ?? null, when]))
    .digest('hex');
  const key = { actionId: `${turnKey}:${fingerprint}`, fingerprint };
  const generation = service.peek(({ home }) => home.generation);
  const reserved = await service.reserveEffect(
    key,
    {
      ...sent,
      chat,
      deliveryId: questionId ? botAnswerDeliveryId(generation) : randomUUID(),
      ...(questionId !== undefined && { questionId }),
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

/** What became of a message, and why when it did not arrive. */
interface MessageOutcome {
  state: Exclude<BotReceiptState, 'queued'>;
  why?: string;
}

/** `turnId` is the calling Home turn's delivery, so a call it repeats is one message. */
export async function messageChild(
  context: ChildMessageContext,
  turnId: string,
  input: ChildMessageInput,
) {
  const { service, requireCurrent, byOwner } = context;
  const { chat, text, questionId, when = 'next-step' } = input;
  requireCurrent();
  const child = service.peek((bot) => activeChild(bot, chat));
  if (!child) throw new Error('Message an unstopped child from chat_list.');
  const kind = questionKind(context, chat, questionId);
  const { commitmentId } = child;
  const { key, intent, created } = await reserveMessage(
    service,
    `${MESSAGE_ACTION}:${turnId}`,
    input,
    { commitmentId, ...(kind === 'native' && { native: true }), ...(byOwner && { byOwner }) },
    () => {
      requireCurrent();
      requireBinding(service, chat, child.epoch);
    },
  );
  const deliveryId = String(objectValue(intent.destination)?.deliveryId);
  const reply = (state: BotReceiptState, question?: 'answered' | 'stale', next?: string) => ({
    chat,
    deliveryId,
    state,
    ...(question && state === 'delivered' && { question }),
    ...(next && { next }),
  });
  const onItsWay = `${chat} is at work and gets this ${ON_ITS_WAY[when]}. Go on without waiting: you hear only if it does not arrive.`;
  // Another call is handing it over, or recovery will settle it.
  if (!created)
    return reply(intent.state, undefined, intent.state === 'queued' ? onItsWay : undefined);
  const event = {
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
      const isCurrent = () => bindingRefusal(service, child) === undefined;
      if (await answeredInPlace(context, input, deliveryId, isCurrent)) {
        await service.recordEffect(key, 'queued', 'delivered', 'answered-in-place', event);
        return reply('delivered', 'answered');
      }
    }
  } finally {
    started.delete(key.actionId);
  }
  // A native question nothing waits on any more gets its answer as a framed message.
  const question = kind && ({ native: 'stale', ask: 'answered' } as const)[kind];
  const settled = settleMessage(context, child, { key, deliveryId, input, event });
  const soon = await Promise.race([settled, delay(REPLY_WAIT_MS, undefined, { ref: false })]);
  if (soon) return reply(soon.state, question, soon.why);
  void settled.then((outcome) => tellUndelivered(context, child, deliveryId, outcome));
  return reply('queued', undefined, onItsWay);
}

/**
 * Sends the agent `chat` the news of its helpers as one message. It waits for the record of
 * it alone, and what became of it decides whether Home hears the news instead.
 */
export async function tellOwner(
  { service, ...context }: Omit<ChildMessageContext, 'requireCurrent'>,
  chat: string,
  news: readonly BotInboxItem[],
): Promise<void> {
  const child = service.peek((bot) => activeChild(bot, chat));
  // Its end gave the news to Home.
  if (!child) return;
  const requireCurrent = () => {
    requireBinding(service, chat, child.epoch);
  };
  const ids = news.map(({ id }) => id);
  const lines = news.map(({ text }) => text);
  const text = (news.every(isWorkerAnswer) ? lines : ['From your helpers:', ...lines]).join('\n');
  const input = { chat, text };
  const { commitmentId } = child;
  try {
    const { key, intent, created } = await reserveMessage(
      service,
      `${MESSAGE_ACTION}:news:${ids.join()}`,
      input,
      { commitmentId, news: ids },
      requireCurrent,
    );
    if (!created) return;
    const deliveryId = String(objectValue(intent.destination)?.deliveryId);
    void settleMessage({ service, ...context, requireCurrent }, child, { key, deliveryId, input });
  } catch (error) {
    console.error(`Bot could not send ${chat} the news of its helpers`, error);
    await service.giveNewsToHome(ids);
  }
}

/** How long Home's turn stays with a message before it goes on without its receipt. */
const REPLY_WAIT_MS = 3_000;

const ON_ITS_WAY = {
  'next-step': 'at its next step, or once its turn ends',
  'after-turn': 'once its turn ends',
  now: 'as soon as its turn has stopped',
} as const;

interface OutgoingMessage {
  key: { actionId: string; fingerprint: string };
  deliveryId: string;
  input: ChildMessageInput;
  event?: Parameters<BotService['recordEffect']>[4];
}

/** Hands a message over and saves what became of it. It never rejects, since its call may have returned. */
async function settleMessage(
  context: ChildMessageContext,
  child: BotChildLaunch,
  message: OutgoingMessage,
): Promise<MessageOutcome> {
  const { service } = context;
  const { key, event } = message;
  let outcome: MessageOutcome;
  try {
    outcome = await handOver(context, child, message);
  } catch (error) {
    outcome = { state: 'not-delivered', why: errMsg(error) };
  }
  try {
    await service.recordEffect(key, 'queued', outcome.state, undefined, event);
  } catch (error) {
    // Recovery settles it by its transcript.
    console.error(`Bot could not save what became of a message to ${child.appSessionId}`, error);
  } finally {
    handoversOf(service).delete(key.actionId);
  }
  return outcome;
}

/** Into the child's next turn when it is free, and otherwise as `when` says. */
async function handOver(
  { service, host, byOwner }: ChildMessageContext,
  child: BotChildLaunch,
  { key: { actionId }, deliveryId, input }: OutgoingMessage,
): Promise<MessageOutcome> {
  const { appSessionId: chat } = child;
  const { text, questionId, when = 'next-step' } = input;
  const prompt = childMessage(text, questionId);
  const isCurrent = () => bindingRefusal(service, child) === undefined;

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
      if (refusal !== undefined) return `${refusal} ${byOwner ? NO_ROOM_FOR_HELPER : NO_ROOM}`;
      admittedModel = modelId;
    }
  };
  const send = () =>
    deliver(service, host, { chat, prompt, actionId, deliveryId, isCurrent, admit });

  let stops = host.stopCount(chat);
  let isStopping = false;
  let receipt = await send();
  if (receipt.status === 'busy' && when !== 'after-turn' && isCurrent()) {
    if (when === 'now') {
      const running = lastDelivery(service, chat)?.actionId;
      const refusal = await admit();
      if (refusal !== undefined) return { state: 'not-delivered', why: refusal };
      // Its turn may have ended meanwhile and a fix begun, which this message does not cut short.
      isStopping = isCurrent() && lastDelivery(service, chat)?.actionId === running;
      if (isStopping) await host.interrupt(chat);
      stops = host.stopCount(chat);
    }
    if (!isStopping) {
      await service.startHandover(actionId, 'steer');
      const outcome = await host.steer(chat, prompt, isCurrent).catch((error: unknown) => {
        console.error(`Bot could not hand the running turn of ${chat} a message`, error);
        return 'unknown' as const;
      });
      // Its turn may report on it before the receipt is saved.
      if (outcome !== 'declined') handoversOf(service).add(actionId);
      if (outcome === 'taken') return { state: 'delivered' };
      if (outcome === 'unknown') return { state: 'unknown', why: UNCONFIRMED };
    }
  }
  for (let wait = 250; receipt.status === 'busy'; wait = Math.min(wait * 2, 2_000)) {
    await delay(wait);
    // A Stop in its own chat is the user's, and drops what waits there.
    if (host.stopCount(chat) !== stops) return { state: 'not-delivered', why: STOPPED_BY_USER };
    receipt = await send();
  }
  const state = await receiptState(host, child, deliveryId, receipt);
  if (state === 'delivered') return { state };
  if (state === 'unknown') return { state, why: UNCONFIRMED };
  const why = receipt.status === 'unavailable' ? receipt.error : bindingRefusal(service, child);
  const left = isStopping ? 'Its turn was stopped for this, so it is idle now.' : undefined;
  return { state, why: [left, why].filter(Boolean).join(' ') };
}

const UNCONFIRMED = 'It may have arrived. Check with chat_read before you send it again.';
const STOPPED_BY_USER =
  'The user stopped its turn in its own chat first. Ask them before you send it on.';

/** Tells whoever sent it, whose call has returned, of a message its child surely or perhaps never got. */
async function tellUndelivered(
  { service, byOwner }: ChildMessageContext,
  { appSessionId: chat, commitmentId, title }: BotChildLaunch,
  deliveryId: string,
  { state, why }: MessageOutcome,
): Promise<void> {
  // A child stopped since has no use for it, which whoever stopped it knows.
  if (state === 'delivered' || !service.peek((bot) => activeChild(bot, chat))) return;
  const text = `Your message to ${chat} (${title}) ${state === 'unknown' ? 'may not have arrived' : 'did not arrive'}.${why ? ` ${why}` : ''}`;
  await service
    .queueInboxItem(
      {
        source: 'child',
        ...(byOwner && { about: chat }),
        key: `message:${deliveryId}`,
        commitmentId,
        text,
      },
      Date.now() + COALESCE_MS,
    )
    .catch((error: unknown) => {
      console.error(`Bot could not record that a message to ${chat} did not arrive`, error);
    });
}

/** Why `child` may take nothing from Bot any more, or undefined while it may. */
function bindingRefusal(
  service: BotService,
  { appSessionId, epoch }: BotChildLaunch,
): string | undefined {
  try {
    requireBinding(service, appSessionId, epoch);
    return undefined;
  } catch (error) {
    return errMsg(error);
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

const NO_ROOM =
  'Nothing was sent. Come back to it with watch_set, or stop this child and start the work on another account.';

const NO_ROOM_FOR_HELPER =
  'Nothing was sent. Stop this helper and start one on another account, or do the rest yourself.';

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
      await service.startHandover(actionId, 'turn');
      // The turn that takes it may report before the receipt is saved. Until now a report was an earlier turn's.
      started.add(actionId);
      return undefined;
    });
    if (receipt.status !== 'accepted' && receipt.status !== 'unknown') started.delete(actionId);
    return receipt;
  } catch (error) {
    // A hand-over that throws may have reached the runtime, so its transcript decides.
    return { status: 'unknown', error: errMsg(error) };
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
    const { byOwner, chat, deliveryId, commitmentId, native, steered } = destination ?? {};
    if (typeof chat !== 'string' || typeof deliveryId !== 'string') continue;
    const provider = service.peek((bot) => chatProvider(bot, chat));
    const reconciled = await host.reconcile(chat, deliveryId, provider);
    // No transcript names a message given to a running turn, and one of Droid's no answer given in place.
    const isUnnamed = native === true || steered === true;
    const found = isUnnamed && reconciled !== 'delivered' ? 'unknown' : reconciled;
    // News of helpers goes to Home with the receipt itself.
    const isMissed = found !== 'delivered' && newsIn(intent).length === 0;
    if (isMissed && service.peek((bot) => activeChild(bot, chat))) {
      await service.queueInboxItem(
        {
          source: 'child',
          ...(byOwner === true && { about: chat }),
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
