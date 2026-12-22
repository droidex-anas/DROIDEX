import type { BotService } from './BotService.js';
import type { BotHomeHost } from './BotRuntime.js';
import type { BotChildLaunch, BotIntent, BotRecord } from './botStore.js';
import { readCheckoutGit } from './childAllowList.js';
import { pushBranch } from './childBase.js';
import { openQuestion } from './childDeliveries.js';
import { childSettingsView } from './childSettings.js';
import { asked, decisionsOf } from './decisions.js';
import { childState } from './views.js';
import { reservedWorktree } from './workspaceFiles.js';

// What Home learns of a child when it looks: what DROIDEX records and reads for
// itself, beside what the child says.

export type ChildStatusHost = Pick<BotHomeHost, 'isWorking' | 'readLatest'>;

const LISTED_FILES = 40;
const UNREADABLE = 'It could not be read. The worktree may be gone.';

export function listChildren(service: BotService, host: ChildStatusHost, commitmentId: unknown) {
  return service.peek((bot) =>
    bot.intents.flatMap((intent) => {
      const { child } = intent;
      if (!child || (commitmentId !== undefined && child.commitmentId !== commitmentId)) return [];
      return [summary(bot, intent, child, host)];
    }),
  );
}

export async function readChild(service: BotService, host: ChildStatusHost, chat: unknown) {
  const find = (bot: BotRecord) => {
    const intent = bot.intents.find(({ child }) => child?.appSessionId === chat);
    if (!intent?.child) throw new Error('Choose an owned child from chat_list.');
    return { intent, child: intent.child };
  };
  const { child } = service.peek(find);
  const [latest, checkout] = await Promise.all([
    host.readLatest(child.appSessionId),
    readCheckout(child),
  ]);
  // The record is read last, since the child worked on while its files were read.
  return service.peek((bot) => {
    const { intent } = find(bot);
    const { brief, continues, depth, doneWhen, from, route } = child;
    return {
      ...summary(bot, intent, child, host),
      ...waitsFor(bot, child.appSessionId),
      lastReport: lastEvent(bot, child.appSessionId, 'report'),
      ...latest,
      pullRequest: pullRequest(bot, child.appSessionId),
      checkout,
      start: {
        ...{ brief, depth, doneWhen, route },
        ...(from !== undefined && { from }),
        ...(continues !== undefined && { continue: true }),
      },
    };
  });
}

function summary(bot: BotRecord, intent: BotIntent, child: BotChildLaunch, host: ChildStatusHost) {
  const { appSessionId: chat, commitmentId, kind, title, workspaceGrant } = child;
  return {
    chat,
    title,
    commitmentId,
    kind,
    state: childState(bot, intent, chat, host.isWorking),
    delivery: intent.state,
    workspace: workspaceGrant,
    ...childSettingsView(child),
    branch: pushBranch(child),
  };
}

function waitsFor(bot: BotRecord, chat: string) {
  const questionId = openQuestion(bot.intents, chat);
  const decisions = decisionsOf(bot, chat).map((decision) => ({
    decisionId: decision.id,
    asks: asked(decision),
  }));
  return {
    ...(questionId && {
      openQuestion: { questionId, text: lastEvent(bot, chat, 'question')?.text },
    }),
    ...(decisions.length > 0 && { waitsForUser: decisions }),
  };
}

function lastEvent(bot: BotRecord, chat: string, kind: 'report' | 'question') {
  const event = bot.timeline.findLast((item) => item.chat === chat && item.kind === kind);
  return event && { at: new Date(event.at).toISOString(), text: event.text };
}

function pullRequest(bot: BotRecord, chat: string) {
  const watch = bot.watches.findLast((item) => item.kind === 'pr' && item.chat === chat);
  if (watch?.kind !== 'pr') return undefined;
  const { pr: url, lastHead: head, lastCheckStatus: checks, state, endedReason } = watch;
  return { url, head, checks, watch: endedReason ?? state };
}

/** What Git says of the child's checkout now, whatever the child claims. */
async function readCheckout(child: BotChildLaunch) {
  const { cwd, baseCommit: base } = child.workspace;
  if (reservedWorktree(child) !== 'available') return UNREADABLE;
  const run = (args: string[]) => readCheckoutGit(cwd, args);
  const [head, commits, status] = await Promise.all([
    run(['rev-parse', 'HEAD']),
    run(['rev-list', '--count', `${base}..HEAD`]),
    run(['status', '--porcelain=v1']),
  ]);
  if (head === undefined || commits === undefined || status === undefined) return UNREADABLE;
  const changed = status.split('\n').filter(Boolean);
  return {
    base,
    head: head.trim(),
    commits: Number(commits),
    uncommitted: changed.length,
    ...(changed.length > 0 && { files: changed.slice(0, LISTED_FILES) }),
  };
}
