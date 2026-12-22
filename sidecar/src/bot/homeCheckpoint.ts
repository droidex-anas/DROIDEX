import type { BotFileRef } from '@droidex/protocol';
import { fromDroidex } from './botGuidance.js';
import {
  isActiveChildIntent,
  isOpenCommitment,
  type BotCommitment,
  type BotRecord,
} from './botStore.js';
import { pushBranch } from './childBase.js';
import { askedBy, awaitsUser } from './decisions.js';
import { localTime } from './reminders.js';

const CHECKPOINT_MESSAGE_CHARS = 8_000;
/** What the recorded state may take beside the user's messages, and any one entry of it. */
const CHECKPOINT_STATE_CHARS = 16_000;
const CHECKPOINT_ENTRY_CHARS = 4_000;
type HomeMessage = BotRecord['heard'][number];

/** The newest messages that fit a checkpoint, oldest first. The newest is kept even when it alone does not fit. */
export function recentMessages(messages: readonly HomeMessage[]): HomeMessage[] {
  const kept: HomeMessage[] = [];
  let room = CHECKPOINT_MESSAGE_CHARS;
  for (const message of messages.toReversed()) {
    if (kept.length > 0 && message.text.length > room) break;
    room -= message.text.length;
    kept.push(message);
  }
  return kept.reverse();
}

/**
 * What a new Home segment is told before its first turn, read from the store
 * alone: the outgoing model is never asked for a summary. A commitment with work
 * in a workspace the user no longer grants is named without its details, since
 * any of its text may describe that workspace. Undefined when there is nothing
 * to carry over.
 */
export function homeCheckpoint(bot: BotRecord): string | undefined {
  const open = bot.commitments
    .filter(isOpenCommitment)
    .sort((left, right) => right.changedAt - left.changedAt);
  const withheld = new Set(
    bot.intents.flatMap(({ child }) =>
      child && !bot.delegation.workspaces.includes(child.workspaceGrant)
        ? [child.commitmentId]
        : [],
    ),
  );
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
  const state = withinRoom([
    [
      'Open commitments, latest first:',
      open.map((item) => commitmentEntry(item, withheld.has(item.commitmentId))),
    ],
    ['Children still assigned:', childEntries(bot, openIds)],
    [
      'Decisions waiting on the user:',
      bot.decisions
        .filter((decision) => awaitsUser(decision, bot.policyRevision))
        .map((decision) => {
          const { id, commitmentId } = decision;
          const details = withheld.has(commitmentId) ? 'details left out' : askedBy(decision);
          return `- ${id} for ${commitmentId}: ${details}`;
        }),
    ],
    ['Active watches:', watchEntries(bot, withheld)],
  ]);
  const heard = messages.map(({ messageId, text }) => {
    const said = text.slice(0, CHECKPOINT_MESSAGE_CHARS);
    return unconfirmed.has(messageId) ? `- (may never have been read) ${said}` : `- ${said}`;
  });
  if (heard.length > 0) {
    state.push(
      ["The user's messages since the last verified result, in their own words:", ...heard].join(
        '\n',
      ),
    );
  }
  if (state.length === 0) return undefined;
  return fromDroidex(
    [
      "Checkpoint. You are continuing this user's Bot in a new session and cannot see the earlier conversation. This is what DROIDEX recorded. Read current state with your tools before you act on it, and do not repeat work a child already has.",
      ...state,
    ].join('\n\n'),
  );
}

function commitmentEntry(item: BotCommitment, withheld: boolean): string {
  const named = `- ${item.commitmentId} (revision ${String(item.revision)}, ${item.status}): ${item.title}`;
  if (withheld) {
    return `${named}\n  Its details are left out: it has work in a workspace that is no longer granted.`;
  }
  return [
    named,
    `  Goal: ${item.goal}`,
    `  Scope: ${item.scope}`,
    ...item.criteria.map(({ id, text, evidence, state, fact }) => {
      const read = fact ? `: ${fact.summary}, read for ${fact.boundTo}` : '';
      return `  Criterion ${id}: ${text} (${evidence}, ${state}${read})`;
    }),
    ...(item.preview ? [`  Latest: ${item.preview}`] : []),
    ...(item.blocker ? [`  Blocked: ${item.blocker.text}`] : []),
    ...(item.outputs.length > 0 ? [`  Outputs: ${item.outputs.map(outputName).join(', ')}`] : []),
  ].join('\n');
}

/** A workspace path is left out, since its grant may be gone. */
function outputName(ref: BotFileRef): string {
  return ref.kind === 'library'
    ? `artifact ${ref.artifactId} version ${String(ref.version)}`
    : `workspace output ${ref.outputId}`;
}

function childEntries(bot: BotRecord, openIds: ReadonlySet<string>): string[] {
  return bot.intents.flatMap((intent) => {
    const { child } = intent;
    if (!child || !isActiveChildIntent(intent) || !openIds.has(child.commitmentId)) return [];
    const { appSessionId, commitmentId, kind, settings, workspace } = child;
    const assigned = `- ${appSessionId} for ${commitmentId}: ${kind}`;
    if (!isGranted(bot, appSessionId))
      return [`${assigned}. Its workspace is no longer granted, so stop it with chat_stop.`];
    return [
      `${assigned} on ${settings.login.provider} ${settings.modelId}, branch ${pushBranch(child)}, workspace ${workspace.cwd}`,
    ];
  });
}

function watchEntries(bot: BotRecord, withheld: ReadonlySet<string>): string[] {
  return bot.watches.flatMap((watch) => {
    if (watch.state !== 'active') return [];
    if (watch.kind === 'pr' && !isGranted(bot, watch.chat)) return [];
    const subject =
      watch.kind === 'pr'
        ? `${watch.pr} at head ${watch.lastHead ?? 'not read yet'}, checks ${watch.lastCheckStatus ?? 'not read yet'}`
        : `due ${localTime(watch.at)}${watch.repeat ? `, ${watch.repeat.every}` : ''}`;
    const { commitmentId } = watch;
    const reason = commitmentId && withheld.has(commitmentId) ? 'Reason left out.' : watch.reason;
    const owner = commitmentId ? ` for ${commitmentId}` : '';
    return [`- ${watch.watchId}${owner}: ${subject}. ${reason}`];
  });
}

/** Whether the user still grants the workspace this child was given. */
function isGranted(bot: BotRecord, chat: string): boolean {
  const child = bot.intents.find((intent) => intent.child?.appSessionId === chat)?.child;
  return child !== undefined && bot.delegation.workspaces.includes(child.workspaceGrant);
}

/** Each section with the entries that fit the room left, and how many did not. */
function withinRoom(sections: readonly (readonly [string, readonly string[]])[]): string[] {
  let room = CHECKPOINT_STATE_CHARS;
  return sections.flatMap(([heading, entries]) => {
    const kept: string[] = [];
    for (const entry of entries) {
      const text = entry.slice(0, CHECKPOINT_ENTRY_CHARS);
      if (text.length > room) break;
      room -= text.length;
      kept.push(text);
    }
    const left = entries.length - kept.length;
    if (left > 0) kept.push(`- ${String(left)} more not shown. Read them with your tools.`);
    return kept.length > 0 ? [[heading, ...kept].join('\n')] : [];
  });
}
