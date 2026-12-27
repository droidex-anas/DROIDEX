import type { TranscriptEvent } from '@droidex/protocol';
import type { BotService } from './BotService.js';
import type { BotHomeHost } from './BotRuntime.js';
import type { BotChildLaunch, BotIntent, BotLinedUpChild, BotRecord } from './botStore.js';
import { readCheckoutGit } from './checkoutGit.js';
import { pushBranch } from './childBase.js';
import { openQuestion } from './childDeliveries.js';
import { childSettingsView } from './childSettings.js';
import { asked, decisionsOf } from './decisions.js';
import { stillAhead } from './lineup.js';
import { childState } from './views.js';
import { reservedWorktree } from './workspaceFiles.js';

// What Home learns of a child when it looks: what DROIDEX records and reads for
// itself, beside what the child says.

export type ChildStatusHost = Pick<BotHomeHost, 'isWorking' | 'readLatest'>;

const LISTED_FILES = 40;
const LATEST_STEPS = 6;
const STEP_CHARS = 300;
const UNREADABLE = 'It could not be read. Its folder may be gone.';
const NOT_IN_GIT = 'The folder is not in Git, so only the child can say what it changed there.';

export function listChildren(service: BotService, host: ChildStatusHost, commitmentId: unknown) {
  const isListed = (child: { commitmentId: string }) =>
    commitmentId === undefined || child.commitmentId === commitmentId;
  return service.peek((bot) => [
    ...bot.intents.flatMap((intent) =>
      intent.child && isListed(intent.child) ? [summary(bot, intent, intent.child, host)] : [],
    ),
    ...bot.lineup.filter(({ input }) => isListed(input)).map((entry) => linedUpSummary(bot, entry)),
  ]);
}

function linedUpSummary(bot: BotRecord, { chat, input, after }: BotLinedUpChild) {
  const { title, commitmentId, kind, workspace } = input;
  const stillWaitsFor = stillAhead(bot, after);
  return { chat, title, commitmentId, kind, state: 'lined-up', stillWaitsFor, workspace };
}

export async function readChild(service: BotService, host: ChildStatusHost, chat: unknown) {
  const linedUp = service.peek((bot) => {
    const entry = bot.lineup.find((item) => item.chat === chat);
    return entry && { ...linedUpSummary(bot, entry), start: entry.input };
  });
  if (linedUp) return linedUp;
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
    const { autonomy, brief, continues, depth, doneWhen, from, route } = child;
    return {
      ...summary(bot, intent, child, host),
      ...waitsFor(bot, child.appSessionId),
      lastReport: lastEvent(bot, child.appSessionId, 'report'),
      ...latest,
      pullRequest: pullRequest(bot, child.appSessionId),
      checkout,
      start: {
        ...{ autonomy, brief, depth, doneWhen, route },
        ...(from !== undefined && { from }),
        ...(continues !== undefined && { continue: true }),
      },
    };
  });
}

/** Its newest steps, oldest first, each with how it went. */
export function latestSteps(events: readonly TranscriptEvent[]) {
  // A step can be written more than once as it fills in, and its last row holds the most.
  const steps = new Map(
    events
      .filter(({ kind, role }) => kind === 'tool_call' && role === 'primary')
      .map((event) => [event.toolUseId ?? event.id, event]),
  );
  const results = new Map(
    events.filter(({ kind }) => kind === 'tool_result').map((event) => [event.toolUseId, event]),
  );
  return [...steps.values()].slice(-LATEST_STEPS).map(({ ts, toolName, toolArgs, toolUseId }) => {
    const result = toolUseId === undefined ? undefined : results.get(toolUseId);
    return {
      at: new Date(ts).toISOString(),
      tool: toolName,
      ...(toolArgs !== undefined && { input: JSON.stringify(toolArgs).slice(0, STEP_CHARS) }),
      state: result ? (result.isError ? 'failed' : 'done') : 'no result yet',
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
  const decisions = decisionsOf(bot, chat);
  const forYou = decisions.filter(({ forHome }) => forHome);
  const forUser = decisions.filter(({ forHome }) => !forHome);
  return {
    ...(questionId && {
      openQuestion: { questionId, text: lastEvent(bot, chat, 'question')?.text },
    }),
    ...(forYou.length > 0 && {
      waitsForYou: forYou.map((decision) => ({
        ...('requestId' in decision.subject && { requestId: decision.subject.requestId }),
        asks: asked(decision),
        answerWith: 'session_approval',
      })),
    }),
    ...(forUser.length > 0 && {
      waitsForUser: forUser.map((decision) => ({ decisionId: decision.id, asks: asked(decision) })),
    }),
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
  const { workspace } = child;
  if (reservedWorktree(child) !== 'available') return UNREADABLE;
  if (!('branch' in workspace)) return NOT_IN_GIT;
  const { cwd, baseCommit: base } = workspace;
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
