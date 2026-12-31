import { BOT_QUIET_REPLY, type BotHomeMessage, type Teammate } from '@droidex/protocol';
import { clip } from '../clipText.js';
import type { TeammateAnswer } from '../teammates/TeammateAsks.js';
import type { BotRecord } from './botStore.js';
import { queueForHome, queueQuietForHome } from './commitments.js';
import { addHomeMessage, markDelivery } from './homeConversation.js';

// The teammates in Bot's chat. A message that opens with teammates' names goes
// to each of them and costs Bot no turn: Bot is told of both sides with its next one.

/** How much of what was said between the user and a teammate Bot is told. */
const TOLD_CHARS = 2_000;

const quoted = (text: string) => JSON.stringify(clip(text, TOLD_CHARS));

/** Identifies one teammate's ask from a user message in Bot's chat. */
export const teammateAskId = (messageId: string, teammateId: string) =>
  `${messageId}:${teammateId}`;

/** `answer:` keeps it apart from the message it answers, whose id it carries. */
const answerId = (ask: string) => `answer:${ask}`;

/** The user message `ask` answers, stripping the `:teammateId` suffix when present. */
const messageIdOf = (ask: string, teammateId: string): string => {
  const suffix = `:${teammateId}`;
  return ask.endsWith(suffix) ? ask.slice(0, -suffix.length) : ask;
};

/** Every teammate `written` went to failed before reaching its own conversation. */
function allUnreached(
  draft: BotRecord,
  written: Extract<BotHomeMessage, { kind: 'user' }>,
): boolean {
  const targets = written.to ?? [];
  if (targets.length === 0) return true;
  const unreached = new Set(
    draft.conversation
      .filter((one) => one.kind === 'teammate' && one.chat === undefined)
      .map(({ id }) => id),
  );
  return targets.every((teammateId) =>
    unreached.has(answerId(teammateAskId(written.id, teammateId))),
  );
}

/** The user wrote to one or more teammates, which start on it. */
export function addToTeammates(
  draft: BotRecord,
  teammates: readonly Pick<Teammate, 'id' | 'name'>[],
  message: { id: string; text: string; at: number },
): void {
  const ids = teammates.map(({ id }) => id);
  addHomeMessage(draft, { kind: 'user', ...message, delivery: 'queued', to: ids });
  draft.home.teammates = [...new Set([...(draft.home.teammates ?? []), ...ids])];
  for (const { id, name } of teammates) {
    queueQuietForHome(
      draft,
      answerId(teammateAskId(message.id, id)),
      `In this chat the user wrote to their teammate ${name}, not to you: ${quoted(message.text)}. ${name} answers here by itself.`,
      message.at,
    );
  }
}

/**
 * What a teammate answered in this chat, once. What the user asked it Bot only
 * hears along with its next turn. What Bot asked it wakes Bot, which may have
 * something waiting for it.
 */
export function addTeammateAnswer(
  draft: BotRecord,
  { id: ask, teammate: { id, name, look }, chat, text, failed }: Answer,
  at: number,
): void {
  if (draft.conversation.some((message) => message.id === answerId(ask))) return;
  addHomeMessage(draft, {
    kind: 'teammate',
    id: answerId(ask),
    at,
    teammate: { id, name, look },
    ...(chat !== undefined && { chat }),
    text,
    ...(failed && { failed }),
  });
  const said = failed ? `could not answer: ${quoted(text)}` : `answered: ${quoted(text)}`;
  const messageId = messageIdOf(ask, id);
  const written = draft.conversation.find((message) => message.id === messageId);
  if (written?.kind === 'user') {
    if (chat !== undefined) markDelivery(draft, new Set([messageId]), 'delivered');
    else if (written.delivery !== 'delivered' && allUnreached(draft, written))
      markDelivery(draft, new Set([messageId]), 'failed');
    queueQuietForHome(
      draft,
      answerId(ask),
      `In this chat the user wrote to their teammate ${name}, not to you: ${quoted(written.text)}. ${name} ${said}. It shows here.`,
      at,
    );
    return;
  }
  const news = `Your message to the teammate ${name}: it ${said}. The user sees these words here, from ${name} itself, so do not repeat or sum them up. Go on with what waited for them. If nothing did, reply with ${BOT_QUIET_REPLY} alone.`;
  queueForHome(draft, { id: answerId(ask), source: 'home', key: answerId(ask), text: news, at }, 0);
}

/** `chat` is missing when the message never reached the teammate. */
type Answer = Omit<TeammateAnswer, 'chat'> & { chat?: string };

/** At boot nobody is at work yet, and what was on its way to a teammate may not have arrived. */
export function recoverTeammateTalk(draft: BotRecord): void {
  delete draft.home.teammates;
  const lost = draft.conversation.filter(
    (message) =>
      message.kind === 'user' && message.to !== undefined && message.delivery === 'queued',
  );
  markDelivery(draft, new Set(lost.map(({ id }) => id)), 'unknown');
}
