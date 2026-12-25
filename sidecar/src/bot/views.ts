import { statSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type {
  BotActivityDetail,
  BotActivityRow,
  BotCommitmentStatus,
  BotFileRef,
  BotFileRow,
} from '@droidex/protocol';
import { botActivityRowSchema } from '@droidex/protocol/wire';
import type { LibraryService } from '../library/LibraryService.js';
import {
  LibraryAuthorizationError,
  resolveAndReadAllowedArtifactPath,
} from '../library/librarySourcePath.js';
import { childRole } from './botRoles.js';
import {
  isActiveChildIntent,
  isOpenCommitment,
  type BotChildLaunch,
  type BotCommitment,
  type BotIntent,
  type BotOutput,
  type BotPrWatch,
  type BotRecord,
} from './botStore.js';
import { pushBranch } from './childBase.js';
import { isWaiting } from './childSupervision.js';
import { asked, awaitsUser, decisionView } from './decisions.js';
import { readWorkspaceFile, reservedWorktree } from './workspaceFiles.js';

// Activity and Files (docs/internal/bot-architecture.md 5.5), read from one
// committed record. Every row is returned with that record's `seq`, so there is
// no page or cursor that a commit could move while a client reads.

type Bot = Readonly<BotRecord>;
type ChildState = BotActivityDetail['children'][number]['state'];
type TimelineEntry = BotActivityDetail['timeline'][number];
type PullRequest = BotActivityDetail['pullRequests'][number];
type FileLibrary = Pick<LibraryService, 'hasExactVersion'>;

type OpenedFile =
  | {
      ref: BotFileRef;
      availability: 'available';
      path?: string;
      root?: string;
      changedSince?: true;
    }
  | { ref: BotFileRef; availability: 'missing' | 'revoked' };

export function activityRow(bot: Bot, item: BotCommitment): BotActivityRow {
  const { commitmentId, revision, status } = item;
  return {
    status,
    commitmentId,
    revision,
    title: item.title,
    sourceMessageId: item.sourceMessageId,
    preview: item.preview,
    criteria: botActivityRowSchema.shape.criteria.parse(item.criteria),
    blocker: item.blocker,
    changedAt: item.changedAt,
    outputs: item.outputs,
    actions: [
      ...(isOpenCommitment(item)
        ? ([
            { command: 'bot.commitment.cancel', commitmentId, revision },
            {
              command: status === 'paused' ? 'bot.commitment.resume' : 'bot.commitment.pause',
              commitmentId,
              revision,
            },
            { command: 'bot.commitment.steer', commitmentId, revision },
          ] as const)
        : []),
      ...openDecisions(bot, commitmentId).map((decision) => ({
        command: 'bot.decision.settle' as const,
        decisionId: decision.id,
        revision: decision.revision,
      })),
      ...bot.intents.flatMap((intent) =>
        intent.child?.commitmentId === commitmentId && isActiveChildIntent(intent)
          ? [
              {
                command: 'bot.chat.stop' as const,
                chat: intent.child.appSessionId,
                epoch: intent.child.epoch,
              },
            ]
          : [],
      ),
    ],
  };
}

/** One row per commitment, the latest change first. */
export function activityRows(
  bot: Bot,
  statuses?: readonly BotCommitmentStatus[],
): BotActivityRow[] {
  return bot.commitments
    .filter(({ status }) => statuses === undefined || statuses.includes(status))
    .map((item) => activityRow(bot, item))
    .sort((left, right) => right.changedAt - left.changedAt);
}

/** `isWorking` says whether a chat runs a turn now; without it a child counts as working. */
export function activityDetail(
  bot: Bot,
  item: BotCommitment,
  isWorking: (chat: string) => boolean = () => true,
): BotActivityDetail {
  const { commitmentId } = item;
  const chats = bot.chatWatches
    .filter((watch) => watch.commitmentId === commitmentId)
    .map(({ chat, handled }) => ({ chat, ...(handled && { handled }) }));
  return {
    ...activityRow(bot, item),
    goal: item.goal,
    scope: item.scope,
    // A commitment saved before its message was kept still has the goal, which quotes it.
    source: item.source ?? { text: item.goal, at: item.createdAt },
    timeline: timeline(bot, item),
    children: bot.intents.flatMap((intent) => {
      const { child } = intent;
      if (child?.commitmentId !== commitmentId) return [];
      const { pending, settingsRevision } = child;
      return [
        {
          chat: child.appSessionId,
          epoch: child.epoch,
          role: childRole(child.kind),
          kind: child.kind,
          login: child.settings.login,
          ...childSettings(child),
          settingsRevision,
          ...(pending && { pending: childSettings(pending) }),
          state: childState(bot, intent, child.appSessionId, isWorking),
          title: child.title,
          branch: pushBranch(child),
        },
      ];
    }),
    pullRequests: pullRequests(bot, commitmentId),
    ...(chats.length > 0 && { chats }),
    decisions: openDecisions(bot, commitmentId).map((decision) =>
      decisionView(decision, bot.policyRevision),
    ),
  };
}

function childSettings({ settings, autonomy }: Pick<BotChildLaunch, 'settings' | 'autonomy'>) {
  const { modelId, reasoningEffort } = settings;
  return { modelId, ...(reasoningEffort && { reasoningEffort }), autonomy };
}

export function openDecisions(bot: Bot, commitmentId: string) {
  return bot.decisions.filter(
    (decision) =>
      decision.commitmentId === commitmentId && awaitsUser(decision, bot.policyRevision),
  );
}

export function childState(
  bot: Bot,
  intent: BotIntent,
  chat: string,
  isWorking: (chat: string) => boolean,
): ChildState {
  if (intent.state === 'queued') return 'starting';
  if (intent.state === 'cancelled') return 'stopped';
  if (!isActiveChildIntent(intent)) return 'failed';
  if (isWaiting(bot, chat)) return 'waiting';
  return isWorking(chat) ? 'running' : 'idle';
}

/** The stored events, with what the decisions and criteria themselves already record. */
function timeline(bot: Bot, { commitmentId, criteria }: BotCommitment): TimelineEntry[] {
  const events = bot.timeline
    .filter((event) => event.commitmentId === commitmentId)
    .map(({ at, kind, text, chat }) => ({ at, kind, text, ...(chat && { chat }) }));
  const decisions = bot.decisions.flatMap((decision): TimelineEntry[] => {
    if (decision.commitmentId !== commitmentId) return [];
    const { subject, settlement } = decision;
    const chat = 'chat' in subject ? { chat: subject.chat } : {};
    const question = asked(decision);
    return [
      { at: decision.createdAt, kind: 'decision', text: question, ...chat },
      ...(settlement
        ? [{ at: settlement.at, kind: 'decision' as const, text: settled(settlement), ...chat }]
        : []),
    ];
  });
  const evidence = criteria.flatMap(({ text, fact }): TimelineEntry[] =>
    fact ? [{ at: fact.readAt, kind: 'evidence', text: `${text}: ${fact.summary}` }] : [],
  );
  return [...events, ...decisions, ...evidence].sort((left, right) => left.at - right.at);
}

function settled({ by, choice }: NonNullable<BotRecord['decisions'][number]['settlement']>) {
  const who = by === 'user' ? 'You' : 'A standing rule';
  switch (choice.kind) {
    case 'approve':
      return `${who} approved it.`;
    case 'always':
      return `${who} allowed it for good.`;
    case 'deny':
      return `${who} denied it.`;
    case 'later':
      return `${who} left it for later.`;
    case 'option':
      return `${who} chose: ${choice.option}`;
    case 'answer':
      return `${who} answered: ${choice.text}`;
  }
}

/** Each PR as its latest watch last read it. One whose head was never read is left out. */
function pullRequests(bot: Bot, commitmentId: string): PullRequest[] {
  const latest = new Map<string, BotPrWatch>();
  for (const watch of bot.watches) {
    if (watch.kind === 'pr' && watch.commitmentId === commitmentId) latest.set(watch.pr, watch);
  }
  return [...latest.values()].flatMap((watch) => {
    const { pr, lastHead, lastCheckStatus = 'unknown', state, chat } = watch;
    if (!lastHead) return [];
    return [
      {
        url: pr,
        head: lastHead,
        state: pullRequestState(watch),
        // A PR with no checks at all has proven nothing.
        ci: lastCheckStatus === 'empty' ? 'unknown' : lastCheckStatus,
        ...(state === 'active' && { owner: chat }),
      },
    ];
  });
}

function pullRequestState({ state, endedReason }: BotPrWatch): PullRequest['state'] {
  if (endedReason === 'merged' || endedReason === 'closed') return endedReason;
  return state === 'active' ? 'open' : 'unknown';
}

/** Everything Bot recorded, the newest first, and whether each can still be opened. */
export function fileRows(bot: Bot, library: FileLibrary | undefined): BotFileRow[] {
  // A child's outputs share its folder, and checking that may run Git, so it is checked once.
  const checked = new Map<BotChildLaunch, BotFileRow['availability']>();
  const worktreeState = (child: BotChildLaunch) => {
    const state = checked.get(child) ?? reservedWorktree(child);
    checked.set(child, state);
    return state;
  };
  return bot.outputs
    .map((output) => ({
      ref: output.ref,
      type: output.type,
      title: output.title,
      commitmentId: output.commitmentId,
      ...(output.chat && { chat: output.chat }),
      createdAt: output.createdAt,
      availability: locate(bot, output, library, worktreeState).availability,
    }))
    .sort((left, right) => right.createdAt - left.createdAt);
}

/** Where a recorded output opens. Undefined for a ref Bot never recorded, whatever it names. */
export function openFile(
  bot: Bot,
  ref: BotFileRef,
  library: FileLibrary | undefined,
): OpenedFile | undefined {
  const output = bot.outputs.find((item) => isDeepStrictEqual(item.ref, ref));
  if (!output) return undefined;
  const { availability, file } = locate(bot, output, library);
  if (availability !== 'available' || !file) return { ref, availability };
  const { path, cwd: root } = file;
  try {
    const changed = readWorkspaceFile(path, root).sha256 !== output.sha256;
    return { ref, availability, path, root, ...(changed && { changedSince: true }) };
  } catch (error) {
    // It was swapped for something outside the worktree since it was located.
    if (error instanceof LibraryAuthorizationError) return { ref, availability: 'revoked' };
    // It was readable when recorded, and has since outgrown the read limit.
    return { ref, availability, path, root, changedSince: true };
  }
}

function locate(
  bot: Bot,
  { ref, chat }: BotOutput,
  library: FileLibrary | undefined,
  worktreeState: (child: BotChildLaunch) => BotFileRow['availability'] = reservedWorktree,
): { availability: BotFileRow['availability']; file?: { path: string; cwd: string } } {
  if (ref.kind === 'library') {
    return { availability: inLibrary(library, ref) ? 'available' : 'missing' };
  }
  const child = bot.intents.find((intent) => intent.child?.appSessionId === chat)?.child;
  if (!child || !bot.delegation.workspaces.includes(child.workspaceGrant))
    return { availability: 'revoked' };
  const worktree = worktreeState(child);
  if (worktree !== 'available') return { availability: worktree };
  try {
    const { cwd } = child.workspace;
    const { sourcePath: path } = resolveAndReadAllowedArtifactPath(ref.path, [cwd], false);
    return statSync(path).isFile()
      ? { availability: 'available', file: { path, cwd } }
      : { availability: 'missing' };
  } catch (error) {
    // A path that now leads out of the folder is no longer inside the user's grant.
    return { availability: error instanceof LibraryAuthorizationError ? 'revoked' : 'missing' };
  }
}

function inLibrary(
  library: FileLibrary | undefined,
  { artifactId, version }: Extract<BotFileRef, { kind: 'library' }>,
): boolean {
  try {
    return library?.hasExactVersion(artifactId, version) ?? false;
  } catch (error) {
    // Files are projected inside a commit, which an unreadable Library must not undo.
    console.error(`Bot could not look up artifact ${artifactId} in the Library`, error);
    return false;
  }
}
