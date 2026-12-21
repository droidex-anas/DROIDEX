import {
  isRecord,
  type ClientCommand,
  type PrAutoFixWatch,
  type ServerEvent,
  type SessionSummary,
} from '@droidex/protocol';

/**
 * A Bot Home segment or a Bot child, read from its summary so a restored one
 * counts too. Any one mark is enough: a summary missing the others is still
 * the Bot's, never an ordinary chat.
 */
export function isBotSummary(
  summary: Partial<Pick<SessionSummary, 'sessionPurpose' | 'startedBy' | 'botTools'>>,
): boolean {
  return (
    summary.sessionPurpose === 'bot' ||
    summary.startedBy?.by === 'bot' ||
    summary.botTools !== undefined
  );
}

/**
 * Whether a transcript head line carries any Bot mark, whole or partial.
 * Checked apart from display admission so an undelivered or incomplete Bot
 * transcript stays out of ordinary history and resume.
 */
export function isBotTranscriptStart(start: {
  sessionPurpose?: unknown;
  startedBy?: unknown;
  botTools?: unknown;
}): boolean {
  return (
    start.sessionPurpose === 'bot' ||
    start.botTools !== undefined ||
    (isRecord(start.startedBy) && start.startedBy.by === 'bot')
  );
}

export const MANAGED_BY_BOT = 'Bot manages this chat.';

/** Where to go instead, for the ordinary commands a person is likeliest to try on a Bot chat. */
const BOT_REFUSALS: Partial<Record<ClientCommand['type'], string>> = {
  'approval.respond': `${MANAGED_BY_BOT} Settle its decision with bot.decision.settle.`,
  'question.respond': `${MANAGED_BY_BOT} Settle its decision with bot.decision.settle.`,
  'session.send': `${MANAGED_BY_BOT} Message Bot with bot.home.send or steer the work with bot.commitment.steer.`,
  'session.updateSettings': `${MANAGED_BY_BOT} Change Bot's settings with bot.home.updateSettings.`,
  'session.interrupt': `${MANAGED_BY_BOT} Stop it with bot.home.stop or bot.chat.stop.`,
  'session.close': `${MANAGED_BY_BOT} Stop it with bot.home.stop or bot.chat.stop.`,
};

/** Why an ordinary command is refused on a Bot chat. Every one is: the Bot reaches its chats itself. */
export function botRefusal(command: ClientCommand): string {
  return BOT_REFUSALS[command.type] ?? MANAGED_BY_BOT;
}

/** The chat an ordinary command acts on: its own, its provider session's, or for a native child, its parent's. */
export function commandTarget(command: ClientCommand): string | undefined {
  if ('appSessionId' in command && typeof command.appSessionId === 'string')
    return command.appSessionId;
  if ('parentAppSessionId' in command && typeof command.parentAppSessionId === 'string')
    return command.parentAppSessionId;
  if ('providerSessionId' in command && typeof command.providerSessionId === 'string')
    return command.providerSessionId;
  return undefined;
}

/** The chats an event names, on itself or on the record it carries. */
function namedChats(event: ServerEvent): string[] {
  const ids: string[] = [];
  for (const value of [event, ...Object.values(event as Record<string, unknown>)]) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const record = value as {
      appSessionId?: unknown;
      parentAppSessionId?: unknown;
      providerSessionId?: unknown;
    };
    if (typeof record.appSessionId === 'string') ids.push(record.appSessionId);
    if (typeof record.parentAppSessionId === 'string') ids.push(record.parentAppSessionId);
    if (typeof record.providerSessionId === 'string') ids.push(record.providerSessionId);
  }
  return ids;
}

/**
 * An event as an ordinary window may see it: nothing about a Bot chat, and
 * lists without their Bot entries. The Bot's own views travel as `bot.*` events.
 */
export function ordinaryEvent(
  event: ServerEvent,
  isBot: (id: string) => boolean,
): ServerEvent | undefined {
  if (event.type.startsWith('bot.')) return event;
  const ordinary = (id: string) => !isBot(id);
  const ordinaryKeys = <T>(map: Record<string, T>) =>
    Object.fromEntries(Object.entries(map).filter(([id]) => ordinary(id)));
  switch (event.type) {
    case 'sessions.processes':
      return { ...event, processes: ordinaryKeys(event.processes) };
    case 'history.list':
      return { ...event, sessions: event.sessions.filter((s) => ordinary(s.providerSessionId)) };
    case 'chats.organization':
      return { ...event, chats: ordinaryKeys(event.chats) };
    case 'needsYou.items':
      return {
        ...event,
        items: event.items.filter(
          (item) => ordinary(item.parentAppSessionId) && ordinary(item.sourceAppSessionId),
        ),
      };
    case 'pr_autofix.snapshot':
      return {
        ...event,
        prAutoFixWatches: event.prAutoFixWatches.filter((watch) => ordinary(watch.appSessionId)),
      };
    default:
      return namedChats(event).every(ordinary) ? event : undefined;
  }
}

/**
 * Reads the PR watch snapshot only after boot reconciliation succeeds, so a
 * failed history load never publishes unfiltered Bot watches on startup or
 * reconnect.
 */
export async function prWatchesWhenSessionsKnown(
  whenSessionsKnown: () => Promise<void>,
  readSnapshot: () => PrAutoFixWatch[],
): Promise<PrAutoFixWatch[] | undefined> {
  try {
    await whenSessionsKnown();
  } catch {
    return undefined;
  }
  return readSnapshot();
}
