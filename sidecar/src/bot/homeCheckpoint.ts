import type { BotFileRef } from '@droidex/protocol';
import { fromDroidex } from './botGuidance.js';
import {
  isActiveChildIntent,
  isOpenCommitment,
  type BotCommitment,
  type BotRecord,
} from './botStore.js';
import { pushBranch } from './childBase.js';
import { askedBy, awaitsUser, decisionsOf } from './decisions.js';
import { briefOf } from './homeConversation.js';
import { stillAhead } from './lineup.js';
import { localTime, rhythmNote } from './reminders.js';
import { childState, openDecisions } from './views.js';

const CHECKPOINT_MESSAGE_CHARS = 8_000;
/** What the recorded state may take beside the conversation, and any one entry of it. */
const CHECKPOINT_STATE_CHARS = 16_000;
const CHECKPOINT_ENTRY_CHARS = 4_000;
/** How many commitments Home is reminded of on its turns. */
const LISTED_WORK = 12;
const NOBODY_WORKS =
  'nobody works on it now. Take its next step, or finish it with item_finish if it is done';

/**
 * The end of the conversation, oldest first, as far as it fits: what the user
 * said in full, with the task it hands over until a commitment has that, and
 * what Bot said unless `omitsBot`. The newest is kept even
 * when it alone does not fit.
 */
function recentWords(bot: BotRecord, omitsBot: boolean): string[] {
  const taken = new Set(bot.commitments.map(({ sourceMessageId }) => sourceMessageId));
  const words = bot.conversation.flatMap((message) => {
    if (message.kind === 'bot') return omitsBot ? [] : [`You: ${message.text}`];
    if (message.kind !== 'user') return [];
    const brief = taken.has(message.id) ? undefined : briefOf(bot, message.id);
    // Apart, since a long brief must not push out what the user said.
    const withTask = (said: string) =>
      brief === undefined ? [said] : [brief.slice(0, CHECKPOINT_ENTRY_CHARS), said];
    if (message.delivery === 'delivered') return withTask(`User: ${message.text}`);
    // What is still queued goes to Home as its own input.
    return message.delivery === 'unknown'
      ? withTask(`User (you may never have read this): ${message.text}`)
      : [];
  });
  const kept: string[] = [];
  let room = CHECKPOINT_MESSAGE_CHARS;
  for (const said of words.reverse()) {
    if (kept.length > 0 && said.length > room) break;
    room -= said.length;
    kept.push(said.slice(0, CHECKPOINT_MESSAGE_CHARS));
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
    [
      ...bot.intents.flatMap(({ child }) =>
        child ? [{ ...child, workspace: child.workspaceGrant }] : [],
      ),
      ...bot.lineup.map(({ input }) => input),
    ].flatMap(({ workspace, commitmentId }) =>
      bot.delegation.workspaces.includes(workspace) ? [] : [commitmentId],
    ),
  );
  const openIds = new Set(open.map(({ commitmentId }) => commitmentId));
  const state = withinRoom([
    [
      'Open commitments, latest first:',
      open.map((item) => commitmentEntry(item, withheld.has(item.commitmentId))),
    ],
    ['Children still assigned:', childEntries(bot, openIds)],
    ['Children lined up:', linedUpEntries(bot, openIds)],
    [
      'Decisions waiting on the user:',
      bot.decisions
        .filter((decision) => awaitsUser(decision, bot.policyRevision))
        .map((decision) => {
          const { id, commitmentId } = decision;
          if (commitmentId === undefined) return `- ${id}: ${askedBy(decision)}`;
          const details = withheld.has(commitmentId) ? 'details left out' : askedBy(decision);
          return `- ${id} for ${commitmentId}: ${details}`;
        }),
    ],
    ['Active watches:', watchEntries(bot, withheld)],
  ]);
  // Any of Bot's words may describe a workspace that is no longer granted.
  const words = recentWords(bot, withheld.size > 0);
  if (words.length > 0) state.push(['The end of your conversation:', ...words].join('\n\n'));
  if (state.length === 0) return undefined;
  return fromDroidex(
    [
      "Checkpoint. You are continuing this user's Bot in a new session and cannot see the earlier conversation. This is what DROIDEX recorded. Read current state with your tools before you act on it, and do not repeat work a child already has.",
      ...state,
    ].join('\n\n'),
  );
}

/**
 * What is open and what moves it, in a line each. Home's
 * conversation spans days and its harness compacts it, so it is told again
 * whenever this changed. Undefined when nothing is open.
 */
export function openWork(bot: BotRecord, isWorking: (chat: string) => boolean): string | undefined {
  const open = bot.commitments
    .filter(isOpenCommitment)
    .sort((left, right) => right.changedAt - left.changedAt);
  if (open.length === 0) return undefined;
  // In a fixed order, so that only news of them makes the text differ.
  const listed = open
    .slice(0, LISTED_WORK)
    .sort((left, right) => left.commitmentId.localeCompare(right.commitmentId));
  const rows = listed.map((item) => {
    const movers = moversOf(bot, item.commitmentId, isWorking);
    const still = item.status === 'paused' ? 'the user paused it' : NOBODY_WORKS;
    return `- ${item.commitmentId} "${item.title}" (${item.status}): ${movers.join('; ') || still}`;
  });
  const left = open.length - rows.length;
  if (left > 0) rows.push(`- ${String(left)} more. Read them with item_list.`);
  return fromDroidex(['Your open work now:', ...rows].join('\n'));
}

/** The children, watches, chats of the user's and questions that will wake Home for a commitment. */
function moversOf(
  bot: BotRecord,
  commitmentId: string,
  isWorking: (chat: string) => boolean,
): string[] {
  const isOwn = (other: { commitmentId?: string }) => other.commitmentId === commitmentId;
  return [
    ...bot.intents.flatMap((intent) => {
      const { child } = intent;
      if (!child || !isOwn(child) || !isActiveChildIntent(intent)) return [];
      const { appSessionId: chat, kind, settings } = child;
      const state = childState(bot, intent, chat, isWorking);
      // One that has said all it had to waits for nothing but Home.
      if (state === 'idle') return [];
      const forYou =
        state === 'waiting' &&
        !decisionsOf(bot, chat).some((decision) => awaitsUser(decision, bot.policyRevision));
      return [
        `${kind} child ${chat} on ${settings.login.provider} is ${state}${forYou ? ' for your answer' : ''}`,
      ];
    }),
    ...bot.lineup
      .filter(({ input }) => isOwn(input))
      .map(({ chat, input, after }) => {
        const ahead = stillAhead(bot, after).join(' and ');
        return `${input.kind} child ${chat} starts ${ahead ? `after ${ahead}` : 'next'}`;
      }),
    ...bot.watches.flatMap((watch) => {
      if (watch.state !== 'active' || !isOwn(watch)) return [];
      if (watch.kind === 'time') return [`a reminder is due ${localTime(watch.at)}`];
      return [`${watch.pr} has checks ${watch.lastCheckStatus ?? 'not read yet'}`];
    }),
    ...bot.chatWatches
      .filter(isOwn)
      .map(({ chat, handled }) => `you ${handled ? 'handle' : 'follow'} the user's ${chat}`),
    ...openDecisions(bot, commitmentId).map(({ id }) => `${id} waits for the user`),
  ];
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
    const branch = pushBranch(child);
    return [
      `${assigned} on ${settings.login.provider} ${settings.modelId}, ${branch ? `branch ${branch}, ` : ''}workspace ${workspace.cwd}`,
    ];
  });
}

function linedUpEntries(bot: BotRecord, openIds: ReadonlySet<string>): string[] {
  return bot.lineup.flatMap(({ chat, input, after }) => {
    const { commitmentId, kind, title, workspace } = input;
    if (!openIds.has(commitmentId)) return [];
    const named = bot.delegation.workspaces.includes(workspace) ? `, "${title}"` : '';
    return [`- ${chat} for ${commitmentId}: ${kind}${named}, after ${after.join(' and ')}`];
  });
}

function watchEntries(bot: BotRecord, withheld: ReadonlySet<string>): string[] {
  const entry = (
    { watchId, commitmentId, reason }: { watchId: string; commitmentId?: string; reason: string },
    subject: string,
  ) => {
    const owner = commitmentId ? ` for ${commitmentId}` : '';
    const why = commitmentId && withheld.has(commitmentId) ? 'Reason left out.' : reason;
    return `- ${watchId}${owner}: ${subject}. ${why}`;
  };
  const chats = bot.chatWatches.map((watch) =>
    entry(
      watch,
      watch.handled
        ? `chat ${watch.chat}, which you handle for the user`
        : `chat or Project ${watch.chat}`,
    ),
  );
  const watches = bot.watches.flatMap((watch) => {
    if (watch.state !== 'active') return [];
    if (watch.kind === 'pr' && !isGranted(bot, watch.chat)) return [];
    const subject =
      watch.kind === 'pr'
        ? `${watch.pr} at head ${watch.lastHead ?? 'not read yet'}, checks ${watch.lastCheckStatus ?? 'not read yet'}`
        : `due ${localTime(watch.at)}${rhythmNote(watch)}`;
    return [entry(watch, subject)];
  });
  return [...watches, ...chats];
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
