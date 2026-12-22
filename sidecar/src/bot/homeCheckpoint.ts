import { fromDroidex } from './botGuidance.js';
import { isActiveChildIntent, isOpenCommitment, type BotRecord } from './botStore.js';
import { asked, awaitsUser } from './decisions.js';

const CHECKPOINT_MESSAGE_CHARS = 8_000;
type HomeMessage = BotRecord['heard'][number];

/** The newest messages that fit a checkpoint, oldest first. Only a single oversized one is cut. */
export function recentMessages(messages: readonly HomeMessage[]): HomeMessage[] {
  const kept: HomeMessage[] = [];
  let room = CHECKPOINT_MESSAGE_CHARS;
  for (const message of messages.toReversed()) {
    if (message.text.length > room) {
      if (kept.length === 0) kept.push({ ...message, text: message.text.slice(0, room) });
      break;
    }
    room -= message.text.length;
    kept.push(message);
  }
  return kept.reverse();
}

/**
 * What a new Home segment is told before its first turn, read from the store
 * alone: the outgoing model is never asked for a summary. Undefined when there
 * is nothing to carry over.
 */
export function homeCheckpoint(bot: BotRecord): string | undefined {
  const open = bot.commitments.filter(isOpenCommitment);
  const openIds = new Set(open.map(({ commitmentId }) => commitmentId));
  const lastVerified = Math.max(
    0,
    ...bot.commitments
      .filter(({ status }) => status === 'verified')
      .map(({ changedAt }) => changedAt),
  );
  const unconfirmed = new Set(bot.unconfirmed.map(({ messageId }) => messageId));
  const messages = recentMessages(
    [...bot.heard, ...bot.unconfirmed]
      .filter(({ at }) => at > lastVerified)
      .sort((left, right) => left.at - right.at),
  );
  const sections = [
    section(
      'Open commitments:',
      open.map((item) =>
        [
          `- ${item.commitmentId} (revision ${String(item.revision)}, ${item.status}): ${item.title}`,
          `  Goal: ${item.goal}`,
          `  Scope: ${item.scope}`,
          ...item.criteria.map(
            ({ id, text, evidence, state }) => `  Criterion ${id}: ${text} (${evidence}, ${state})`,
          ),
          ...(item.blocker ? [`  Blocked: ${item.blocker.text}`] : []),
        ].join('\n'),
      ),
    ),
    section(
      'Children still assigned:',
      bot.intents.flatMap((intent) => {
        const { child } = intent;
        if (!child || !isActiveChildIntent(intent) || !openIds.has(child.commitmentId)) return [];
        const { appSessionId, commitmentId, kind, settings, workspace } = child;
        return [
          `- ${appSessionId} for ${commitmentId}: ${kind} on ${settings.login.provider} ${settings.modelId}, branch ${workspace.branch}, workspace ${workspace.cwd}`,
        ];
      }),
    ),
    section(
      'Active watches:',
      bot.watches.flatMap((watch) => {
        if (watch.state !== 'active') return [];
        const subject =
          watch.kind === 'pr'
            ? `${watch.pr} at head ${watch.lastHead ?? 'not read yet'}, checks ${watch.lastCheckStatus ?? 'not read yet'}`
            : `due ${new Date(watch.at).toISOString()}`;
        return [`- ${watch.watchId} for ${watch.commitmentId}: ${subject}. ${watch.reason}`];
      }),
    ),
    section(
      'Decisions waiting on the user:',
      bot.decisions
        .filter((decision) => awaitsUser(decision, bot.policyRevision))
        .map((decision) => `- ${decision.id} for ${decision.commitmentId}: ${asked(decision)}`),
    ),
    section(
      "The user's messages since the last verified result, in their own words:",
      messages.map(({ messageId, text }) =>
        unconfirmed.has(messageId) ? `- (may never have been read) ${text}` : `- ${text}`,
      ),
    ),
  ].filter((text) => text !== undefined);
  if (sections.length === 0) return undefined;
  return fromDroidex(
    [
      "Checkpoint. You are continuing this user's Bot in a new session and cannot see the earlier conversation. This is what DROIDEX recorded. Read current state with your tools before you act on it, and do not repeat work a child already has.",
      ...sections,
    ].join('\n\n'),
  );
}

function section(heading: string, lines: readonly string[]): string | undefined {
  return lines.length > 0 ? [heading, ...lines].join('\n') : undefined;
}
