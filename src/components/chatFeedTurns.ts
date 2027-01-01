import { feedItemTailId } from '../hooks/conversationViewportAnchor';
import { promptDisplayText } from '../lib/composePrompt';
import { classifyEvent } from '../lib/transcript';
import { PULL_REQUEST_ASK, type TranscriptEvent } from '@droidex/protocol';
import {
  buildFeed,
  collectTurnFiles,
  isCancellationArtifact,
  isCompactingStatus,
  isCompactionDivider,
  startsTurn,
  type BuildFeedOptions,
  type FeedItem,
} from './chatFeed';
import { liveStep } from './chatFeedLiveStep';
import { isAutomationProposalCall } from '../features/automations/toolNames';
import {
  isProjectUpdateCall,
  isQuestionTool,
  isSpawnCall,
  isTeammateSaveCall,
  postedProjectUpdates,
} from '../lib/tools';
import { chatNotices } from './transcript/chatNoticeText';
import type { ProjectSteps } from './transcript/projectTranscript';
import type { PullRequestTurn } from './pullRequestTurn';

function isTurnBoundary(item: FeedItem): item is Extract<FeedItem, { type: 'message' | 'status' }> {
  return (item.type === 'message' || item.type === 'status') && startsTurn(item.event);
}

// The harness changed the model under the turn, often on a usage limit, the
// user's message changed a setting, or Bot answered a step for them: the answer
// after it went by that.
function isChangeToSee(item: FeedItem): boolean {
  if (item.type !== 'status') return false;
  return item.event.newSetting ?? item.event.modelSwitch?.cause !== undefined;
}

// A teammate asked about the turn's pull request, which is news of its own and no step of the turn.
function isPullRequestAsk(item: FeedItem): boolean {
  return item.type === 'status' && PULL_REQUEST_ASK.test(item.event.text ?? '');
}

// Short preview of a message for the conversation timeline tooltip: whitespace
// (including newlines) is collapsed to single spaces so the hover reads as one
// flowing horizontal snippet, capped in length so a large prompt can't produce
// a huge tooltip.
function turnLabel({ text, skills }: TranscriptEvent): string {
  if (!text) return 'Message';
  const label = promptDisplayText(text, skills);
  if (!label) return 'Message';
  return label.length > 160 ? `${label.slice(0, 160).trimEnd()}…` : label;
}

// The start of the reply under a prompt in the timeline preview, with Markdown
// emphasis and code marks dropped so it reads as plain text.
function replySnippet(text: string): string {
  const snippet = text.replace(/[`*#]/g, '').replace(/\s+/g, ' ').trim();
  return snippet.length > 160 ? `${snippet.slice(0, 160).trimEnd()}…` : snippet;
}

export interface ConversationAnchor {
  id: string;
  label: string;
  reply?: string;
}

// One anchor per user prompt for the conversation timeline: the tick previews the
// prompt and the first reply message under it, and scrolls that prompt to the
// top. Anchoring on prompts keeps the tick count exactly equal to the number of
// prompts (a leading model/spec message no longer adds a stray tick).
export function promptAnchorsFromItems(items: FeedItem[]): ConversationAnchor[] {
  const out: ConversationAnchor[] = [];
  for (const it of items) {
    if (it.type === 'turn_skeleton') {
      out.push({
        id: it.outline.promptEventId,
        label: it.outline.label,
        ...(it.outline.reply !== undefined ? { reply: it.outline.reply } : {}),
      });
      continue;
    }
    if (it.type !== 'message') continue;
    if (it.event.author === 'user') {
      // A notice DROIDEX wrote arrives as a prompt; its tick names who spoke,
      // not the wrapper around it.
      const notices = chatNotices(it.event.text);
      const label = notices ? notices.map((notice) => notice.lead).join(', ') : turnLabel(it.event);
      out.push({ id: it.key, label });
      continue;
    }
    const current = out.at(-1);
    if (current && current.reply === undefined && it.event.text) {
      current.reply = replySnippet(it.event.text) || undefined;
    }
  }
  return out;
}

// The subagent poll call the transcript currently ends on, if any. The dock
// suppresses these calls (the wave card speaks for them), so the tail the user
// sees is an earlier, already-finished step: without this the feed shimmers a
// settled row while the parent's real work — checking on its subagents — goes
// unannounced. Returning the call also lets the cue time the check itself.
// The provider marks a call that polls or stops an agent it is tracking; the
// tool's name alone never says so.
export function trailingSubagentPoll(
  events: TranscriptEvent[],
  grouped: boolean,
): TranscriptEvent | undefined {
  if (!grouped) return undefined;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (isCancellationArtifact(e)) continue;
    if (e.kind === 'tool_call') return e.pollsChildSessionId ? e : undefined;
    if (e.kind !== 'tool_result' || !e.toolUseId) return undefined;
    // A replayed result carries no toolName, so correlate it back to its call —
    // scanning backward from the result, since the call is always just behind it
    // and a forward scan would walk the whole transcript on every render.
    for (let j = i - 1; j >= 0; j--) {
      const call = events[j];
      if (call.kind !== 'tool_call' || call.toolUseId !== e.toolUseId) continue;
      return call.pollsChildSessionId ? call : undefined;
    }
    return undefined;
  }
  return undefined;
}

// Build the grouped feed once so callers can share it (the chat view derives
// timeline anchors from the same items it hands to MessageFeed, instead of
// running buildFeed/groupTurns a second time on every render and switch).
export type GroupedFeedOptions = BuildFeedOptions & {
  specContent?: string;
  changes?: boolean;
  // Compact tool activity: the running turn folds as it goes instead of
  // listing every step.
  foldLiveTurn?: boolean;
  // Settled turns fold into "Worked for …" groups. Surfaces that read an
  // agent's steps verbatim (the agent pane) pass false; the grouping-only
  // options above then have no effect.
  foldTurns?: boolean;
  // The turns the chat's pull request cards follow.
  pullRequestTurns?: readonly PullRequestTurn[];
};

export function buildGroupedFeed(
  events: TranscriptEvent[],
  pending: boolean,
  {
    specContent,
    changes = false,
    foldLiveTurn = false,
    foldTurns = true,
    pullRequestTurns,
    ...feedOptions
  }: GroupedFeedOptions = {},
): FeedItem[] {
  const items = buildFeed(events, feedOptions);
  if (!foldTurns) return items;
  return groupTurns(items, pending, specContent, changes, { foldLiveTurn, pullRequestTurns });
}

// Best-effort end timestamp of a feed item, used to time the live working cue.
export function tailTimestamp(item?: FeedItem): number | undefined {
  if (!item) return undefined;
  if (item.type === 'worked' || item.type === 'turnChanges' || item.type === 'pullRequest')
    return undefined;
  if (item.type === 'tools') {
    if (item.events.length === 0) return undefined;
    const e = item.events[item.events.length - 1];
    return e.endTs ?? e.ts;
  }
  if (item.type === 'diffs') {
    if (item.changes.length === 0) return undefined;
    const c = item.changes[item.changes.length - 1];
    return c.event.endTs ?? c.event.ts;
  }
  if (item.type === 'child_sessions' || item.type === 'screen') {
    const e = item.events.at(-1);
    return e?.endTs ?? e?.ts;
  }
  if (item.type === 'generated_images') {
    const e = item.images.at(-1)?.event;
    return e?.endTs ?? e?.ts;
  }
  if (item.type === 'turn_skeleton') return undefined;
  return item.event.endTs ?? item.event.ts;
}

// Earliest start and latest end timestamps across a set of feed items.
function spanOf(items: FeedItem[]): { start: number; end: number } {
  let start = Infinity;
  let end = -Infinity;
  const consider = (ts?: number, endTs?: number) => {
    if (ts == null) return;
    start = Math.min(start, ts);
    end = Math.max(end, endTs ?? ts);
  };
  for (const it of items) {
    if (it.type === 'tools')
      it.events.forEach((e) => {
        // A question can be answered long after the work around it ended.
        if (e.kind === 'tool_result' && isQuestionTool(e.toolName)) return;
        consider(e.ts, e.endTs);
      });
    else if (it.type === 'diffs')
      it.changes.forEach((c) => {
        consider(c.event.ts, c.event.endTs);
      });
    else if (it.type === 'child_sessions' || it.type === 'screen')
      it.events.forEach((e) => {
        consider(e.ts, e.endTs);
      });
    else if (it.type === 'generated_images')
      it.images.forEach(({ event }) => {
        consider(event.ts, event.endTs);
      });
    else if (
      it.type !== 'worked' &&
      it.type !== 'turnChanges' &&
      it.type !== 'pullRequest' &&
      it.type !== 'turn_skeleton'
    )
      consider(it.event.ts, it.event.endTs);
  }
  if (start === Infinity) return { start: 0, end: 0 };
  return { start, end };
}

// A folded activity item that is purely todo/plan reconciliation (no real tool
// work). Used to decide whether two assistant text fragments are actually one
// final answer split by an internal checklist update. The group must contain a
// plan update and otherwise hold only its own successful results: an id-less
// TodoWrite result classifies as generic tool_activity, so accepting successful
// results keeps `assistant -> TodoWrite -> result -> assistant` a single answer,
// while a failed result keeps the messages distinct so the failure surfaces.
function isReconciliationItem(it: FeedItem): boolean {
  if (it.type !== 'tools') return false;
  let hasPlan = false;
  for (const e of it.events) {
    if (classifyEvent(e) === 'plan_update') {
      hasPlan = true;
      continue;
    }
    if (e.kind === 'tool_result' && !e.isError) continue;
    return false;
  }
  return hasPlan;
}

// What the voice read out, not the turn's written answer: it never becomes the
// answer, never merges into one, and never folds away.
function isSpokenLine(it: FeedItem): boolean {
  return it.type === 'message' && it.event.spoken === true;
}

// Join a trailing assistant fragment back onto the running final answer.
function mergeAssistantMessages(
  prev: Extract<FeedItem, { type: 'message' }>,
  next: Extract<FeedItem, { type: 'message' }>,
): Extract<FeedItem, { type: 'message' }> {
  const text = [prev.event.text ?? '', next.event.text ?? '']
    .map((t) => t.trim())
    .filter(Boolean)
    .join('\n\n');
  return {
    ...next,
    key: prev.key,
    event: {
      ...next.event,
      text,
      ts: prev.event.ts,
    },
  };
}

// A compaction marker announces the turn's context snapshot. It folds into the
// Worked group with the rest of the activity — except when a run holds nothing
// else (a bare /compact), where it stays top-level: there is no work to fold it
// into, and a one-item "Worked for 0s" disclosure would hide the boundary.
function isCompactionMarker(it: FeedItem): boolean {
  return it.type === 'status' && isCompactionDivider(it.event);
}

// A fragment equal to the pinned spec is suppressed by FeedItemView only when
// its whole text matches the spec, so it must never be merged into prose (that
// would defeat the match and render the spec body twice) nor serve as the
// turn's answer (the pinned spec card already renders it).
function isSpecBody(text: string | undefined, specContent: string | undefined): boolean {
  const spec = specContent?.trim();
  return !!spec && (text ?? '').trim() === spec;
}

// The assistant's own written text: what a turn's answer, or a running turn's
// latest note, is made of. A blank fragment says nothing, so it is never the
// answer: a harness that sends the model back to update its plan can leave one
// behind the real reply, which would then fold away in its place.
function isAnswerCandidate(
  it: FeedItem,
  specContent: string | undefined,
): it is Extract<FeedItem, { type: 'message' }> {
  return (
    it.type === 'message' &&
    it.event.author !== 'user' &&
    !isSpokenLine(it) &&
    (it.event.text ?? '').trim() !== '' &&
    !isSpecBody(it.event.text, specContent)
  );
}

function isBlankReply(it: FeedItem): boolean {
  return it.type === 'message' && it.event.author !== 'user' && (it.event.text ?? '').trim() === '';
}

function lastAnswerCandidate(run: FeedItem[], specContent: string | undefined): number {
  for (let i = run.length - 1; i >= 0; i--) {
    if (isAnswerCandidate(run[i], specContent)) return i;
  }
  return -1;
}

// A compaction in progress at the running turn's tail is the feed's centered
// "Compacting…" cue, so it stays out of the fold.
function foldLiveRun(
  run: FeedItem[],
  specContent: string | undefined,
  project: ProjectSteps | undefined,
) {
  const tail = run.at(-1);
  if (tail?.type === 'status' && isCompactingStatus(tail.event.text)) {
    return [...collapseRun(run.slice(0, -1), specContent, true, project), tail];
  }
  return collapseRun(run, specContent, true, project);
}

interface TurnAnswer {
  message: Extract<FeedItem, { type: 'message' }>;
  // Where the merged answer shows: the run index of its first fragment.
  index: number;
  // Run indexes of every fragment and of the plan bookkeeping between them.
  absorbed: Set<number>;
}

// The turn's final answer: the run's last answer candidate, extended backwards
// across gaps holding only reasoning, blank replies and todo/plan reconciliation — the model
// emitted its answer, checked off the plan, then finished the sentence, so
// those fragments are one response (#19). The reconciliation items are
// dropped; the reasoning folds. A running turn's latest note is not merged
// with earlier fragments because it may still be streaming.
function findTurnAnswer(
  run: FeedItem[],
  specContent: string | undefined,
  running: boolean,
): TurnAnswer | undefined {
  const last = lastAnswerCandidate(run, specContent);
  if (last < 0) return undefined;
  const fragments = [last];
  const absorbed = new Set(fragments);
  let s = last;
  while (!running && s > 0) {
    let j = s - 1;
    while (
      j >= 0 &&
      (isReconciliationItem(run[j]) || isBlankReply(run[j]) || run[j].type === 'thinking')
    ) {
      j--;
    }
    // An empty gap merges too: a harness can re-invoke the model on an
    // injected system message the transcript never shows, so the nudge reply
    // lands immediately after the real answer. Without the merge, that
    // trailing bookkeeping reply becomes "the answer" and the real one
    // folds into Worked.
    if (j < 0 || !isAnswerCandidate(run[j], specContent)) break;
    for (let k = j; k < s; k++) {
      if (k === j || isReconciliationItem(run[k]) || isBlankReply(run[k])) absorbed.add(k);
    }
    fragments.unshift(j);
    s = j;
  }
  const message = fragments
    .map((i) => run[i] as Extract<FeedItem, { type: 'message' }>)
    .reduce((merged, fragment) => mergeAssistantMessages(merged, fragment));
  return { message, index: s, absorbed };
}

interface TurnReply {
  index: number;
  reply: FeedItem;
  // The other steps of the reply's tool run, which fold with the rest of the turn.
  steps: FeedItem | undefined;
}

// A settled Project lead turn's reply: its last update that reached the user.
function findTurnReply(run: FeedItem[], project: ProjectSteps | undefined): TurnReply | undefined {
  for (let index = run.length - 1; index >= 0; index--) {
    const item = run[index];
    if (item.type !== 'tools') continue;
    const call = postedProjectUpdates(item.events).at(-1);
    if (!call) continue;
    const result = item.events.find(
      (event) =>
        event.kind === 'tool_result' &&
        event.toolUseId !== undefined &&
        event.toolUseId === call.toolUseId,
    );
    const own = result ? [call, result] : [call];
    // Check retries while the posted update is still in the same tool run.
    const visible = project?.visibleEvents(item.events, false) ?? item.events;
    const rest = visible.filter((event) => !own.includes(event));
    return {
      index,
      reply: { ...item, events: own },
      steps:
        rest.length > 0 ? { type: 'tools', key: `${item.key}-steps`, events: rest } : undefined,
    };
  }
  return undefined;
}

// A mid-turn note long enough to be a report rather than narration: findings,
// a question, a plan. Folding it would hide what the user needed to read, so
// it stays in the chat as a short preview that opens in place.
// "Running the tests now." folds, however many paragraphs it runs to.
const REPORT_MIN_CHARS = 280;

function isReportNote(it: FeedItem): it is Extract<FeedItem, { type: 'message' }> {
  if (it.type !== 'message' || it.event.author === 'user' || isSpokenLine(it)) return false;
  return (it.event.text ?? '').trim().length >= REPORT_MIN_CHARS;
}

// Inside a turn's run a user message is a steer: a prompt opens a new turn.
function isSteer(it: FeedItem): boolean {
  return it.type === 'message' && it.event.author === 'user';
}

// Items no fold may hide. The answer, browser pages and compaction markers are
// placed by collapseRun itself. Once a settled lead turn has posted an update,
// every update but its reply folds with the work.
function staysTopLevel(
  it: FeedItem,
  turnIsLive: boolean,
  updatesFold: boolean,
  project: ProjectSteps | undefined,
): boolean {
  // A steer is the user speaking into the turn, never a step of it.
  if (isSteer(it) || isPullRequestAsk(it)) return true;
  // A failed tool/result must stay visible after the turn completes instead of
  // being buried in a collapsed "Worked for …" group (classifier intent).
  if (it.type === 'error') return true;
  // Proposals are review surfaces, a started chat is someone brought in, and a
  // Project lead's updates are its words to the user, not hidden execution detail.
  if (it.type === 'tools')
    return (
      project?.isStepRun(it.events) === true ||
      it.events.some(
        (event) =>
          isAutomationProposalCall(event) ||
          isSpawnCall(event, it.events) ||
          isTeammateSaveCall(event) ||
          (!updatesFold && isProjectUpdateCall(event)),
      )
    );
  // The user heard this. Folding it into "Worked for …" would hide half of the
  // conversation they just had.
  if (isSpokenLine(it)) return true;
  // The image or design is what the turn produced, not a step along the way:
  // folding it would hide the thing that was asked for.
  if (it.type === 'generated_images' || it.type === 'canvas_artifact') return true;
  // A running turn's subagent can still be running behind a later note. A wave
  // of them is the composer dock's to show, so its record folds with the turn.
  if (it.type === 'child_session') return turnIsLive;
  return isChangeToSee(it);
}

// Collapse an assistant turn: everything the turn did — thinking,
// tool/file activity, statuses, compaction dividers, child-session lines, and
// the assistant's mid-turn notes — folds into ONE "Worked for …" group between
// the prompt and the answer, so a settled turn reads prompt → Worked → final
// response and expanding the fold replays the whole turn (compaction divider
// included) at the configured density. The answer and the items in
// `staysTopLevel` remain outside it; a steer is one of them, so the turn it
// joined keeps one fold, one timer and one changes summary.
// Invariant (#18): the final answer itself is never nested inside a Worked
// group, no matter what trailing work or status follows it.
// A settled Project lead turn reads as one reply: its last update to the user,
// unless the lead wrote on after it, when its closing prose is the reply. The
// turn's other updates and prose fold, so the chat reads one reply per turn
// while the fold keeps the whole turn.
// A turn that has not settled folds the same way around its latest note. Its
// fold keeps the key it will have once the turn settles, so an opened fold
// stays open.
function collapseRun(
  run: FeedItem[],
  specContent?: string,
  running = false,
  project?: ProjectSteps,
): FeedItem[] {
  if (run.length === 0) return [];
  // Named before splitting, which can drop the first item once its retry gets through.
  const foldKey = `worked-${firstEventId(run[0])}`;
  if (project) run = project.splitSteps(run);
  const update = running ? undefined : findTurnReply(run, project);
  const closing = findTurnAnswer(run, specContent, running);
  const reply = update && !(closing && closing.index > update.index) ? update : undefined;
  const answer = reply ? undefined : closing;
  const final = reply?.reply ?? answer?.message;

  // One fold per turn: every foldable item joins the same Worked group even
  // when work continues past the last assistant text, so a turn never shatters
  // into several folds. The group renders before the turn's top-level
  // survivors (below the latest steer while the turn runs, and below a steer
  // that opens the run), with screen cards following the final answer.
  // Foldables carry their run index so compaction markers land at their
  // transcript position inside the fold.
  const foldables: { index: number; item: FeedItem }[] = [];
  const survivors: FeedItem[] = [];
  const screenCards: FeedItem[] = [];
  const markers: { index: number; item: FeedItem }[] = [];
  for (let i = 0; i < run.length; i++) {
    const it = run[i];
    if (i === reply?.index) {
      survivors.push(reply.reply);
      if (reply.steps) foldables.push({ index: i, item: reply.steps });
    } else if (answer?.absorbed.has(i)) {
      if (i === answer.index) survivors.push(answer.message);
    } else if (
      staysTopLevel(it, running, update !== undefined, project) ||
      // It had answered when the user wrote on.
      (!project && i + 1 < run.length && isSteer(run[i + 1]) && isAnswerCandidate(it, specContent))
    ) {
      survivors.push(it);
    } else if (it.type === 'message' && isSpecBody(it.event.text, specContent)) {
      // The pinned spec card already shows it.
      continue;
    } else if (!project && isReportNote(it)) {
      survivors.push({ ...it, clamped: true });
    } else if (it.type === 'screen') {
      // The page or app the turn worked in stays in reach; its steps fold as usual.
      if (final) screenCards.push(it);
      else survivors.push(it);
    } else if (isCompactionMarker(it)) {
      // Provisional: the marker moves into the fold when the run has real work.
      markers.push({ index: i, item: it });
      survivors.push(it);
    } else {
      foldables.push({ index: i, item: it });
    }
  }
  if (final) survivors.splice(survivors.indexOf(final) + 1, 0, ...screenCards);
  // No work to fold: survivors already hold any markers in transcript order.
  if (foldables.length === 0) return survivors;
  // A harness notice with no model work around it, such as Droid's MCP status
  // at session start, is a notice of its own, not a turn that worked.
  if (foldables.every(({ item }) => item.type === 'status'))
    return [...foldables.map(({ item }) => item), ...survivors];
  // A running fold names its latest step only while that step is the turn's
  // tail: once a note or a card follows below it, the fold is just Working.
  // A steer does not end the step, since the running fold moves below it.
  const tail = foldables.at(-1);
  const step =
    running && tail && run.slice(tail.index + 1).every(isSteer)
      ? (liveStep(tail.item) ?? 'Working')
      : undefined;
  const fold = workedFold(foldKey, [...foldables, ...markers], running, step, final);
  // Markers moved into the fold; drop their provisional top-level copies.
  const rest = survivors.filter((it) => !isCompactionMarker(it));
  // Loaded history can open at a steer, which stays above the work it asked for.
  let foldAt = isSteer(run[0]) ? 1 : 0;
  // While the turn runs, its fold sits below the user's latest steer, right
  // above whatever the agent says next.
  if (running) foldAt = rest.findLastIndex(isSteer) + 1;
  rest.splice(foldAt, 0, foldAt < rest.length ? { ...fold, isAbove: true } : fold);
  return rest;
}

// Keys the fold by the run's first event, not its first folded item (a note
// that folds later would change that) nor the item's key (one edit regrouping
// into several re-keys it), so an opened fold is never remounted closed.
function firstEventId(item: FeedItem): string {
  if (item.type === 'diff') return item.event.id;
  if (item.type === 'diffs') return item.changes[0].event.id;
  return item.key;
}

// Keyed by the turn rather than its first folded step, which changes when the
// turn settles and its earlier updates fold, so an opened fold stays open.
function workedFold(
  key: string,
  entries: { index: number; item: FeedItem }[],
  running: boolean,
  step: string | undefined,
  /** Counted too, or the time would fall back as the turn ends. */
  answer: FeedItem | undefined,
): Extract<FeedItem, { type: 'worked' }> {
  const items = entries.sort((a, b) => a.index - b.index).map((entry) => entry.item);
  const { start } = spanOf(items);
  const { end } = spanOf(answer ? [...items, answer] : items);
  return {
    type: 'worked',
    key,
    items,
    durationMs: Math.max(0, end - start),
    ...(running ? { runningSince: start } : {}),
    ...(step ? { step } : {}),
  };
}

// While the turn runs, everything after the prompt that opened it is live.
// Settings rows open a visual turn, but they do not prove the prior generation
// stopped executing.
function turnStartIndex(items: FeedItem[], includeSettingsStatus: boolean): number {
  for (let k = items.length - 1; k >= 0; k -= 1) {
    const item = items[k];
    const boundary = item.type === 'message' || (includeSettingsStatus && item.type === 'status');
    if (boundary && startsTurn(item.event)) return k + 1;
  }
  return 0;
}

function liveTurnStart(items: FeedItem[]): number {
  return turnStartIndex(items, true);
}

export function liveExecutionTurnStart(items: FeedItem[]): number {
  return turnStartIndex(items, false);
}

// A completed turn that edited files gets a top-level "Changes · N files"
// summary so it survives the Worked-for folding. The line counts are the
// panel's to read: totalling them here would compute every diff of every
// settled turn at projection time, most of which never mount.
function turnChangesSummary(run: FeedItem[]): FeedItem[] {
  const files = collectTurnFiles(run);
  if (files.length === 0) return [];
  return [
    {
      type: 'turnChanges',
      key: `changes-${run[0].key}`,
      tailEventId: feedItemTailId(run[run.length - 1]),
      files,
    },
  ];
}

// A pull request's card, under the turn that last worked on the PR.
function pullRequestCard(
  run: FeedItem[],
  opener: TranscriptEvent,
  turn: PullRequestTurn,
): FeedItem {
  return {
    type: 'pullRequest',
    key: `pull-request-${turn.url}`,
    tailEventId: feedItemTailId(run[run.length - 1]),
    appSessionId: opener.appSessionId,
    url: turn.url,
    action: turn.action,
  };
}

// Images made one after another share a row once the steps between them have
// folded away.
function joinGeneratedImages(items: FeedItem[]): FeedItem[] {
  const out: FeedItem[] = [];
  for (const item of items) {
    const last = out.at(-1);
    if (item.type === 'generated_images' && last?.type === 'generated_images') {
      out[out.length - 1] = { ...last, images: [...last.images, ...item.images] };
    } else {
      out.push(item);
    }
  }
  return out;
}

// Fold completed assistant turns into "Worked for …" groups. The in-flight turn
// (while pending) is left expanded so live thinking/tools/status keep streaming,
// unless `foldLiveTurn` asks for one running fold above its latest note.
// `changes` adds each completed turn's changes summary, and `pullRequestTurns`
// names the completed turn each pull request's card follows.
export function groupTurns(
  items: FeedItem[],
  pending: boolean,
  specContent?: string,
  changes = false,
  {
    foldLiveTurn = false,
    project,
    pullRequestTurns = [],
  }: {
    foldLiveTurn?: boolean;
    project?: ProjectSteps;
    pullRequestTurns?: readonly PullRequestTurn[];
  } = {},
): FeedItem[] {
  const out: FeedItem[] = [];
  const liveFrom = pending ? liveTurnStart(items) : items.length;
  let opener: TranscriptEvent | undefined;
  let i = 0;
  while (i < items.length) {
    const item = items[i];
    if (isTurnBoundary(item)) {
      opener = item.event;
      out.push(item);
      i++;
      continue;
    }
    const runStart = i;
    const run: FeedItem[] = [];
    while (i < items.length && !isTurnBoundary(items[i])) {
      run.push(items[i]);
      i++;
    }
    if (runStart < liveFrom) {
      const steps = run.filter((it) => !isPullRequestAsk(it));
      out.push(...collapseRun(steps, specContent, false, project));
      if (changes) out.push(...turnChangesSummary(run));
      for (const turn of pullRequestTurns)
        if (opener?.id === turn.turnId) out.push(pullRequestCard(run, opener, turn));
      out.push(...run.filter(isPullRequestAsk));
    } else if (foldLiveTurn) {
      out.push(...foldLiveRun(run, specContent, project));
    } else {
      out.push(...(project?.splitSteps(run) ?? run));
    }
  }
  return joinGeneratedImages(out);
}
