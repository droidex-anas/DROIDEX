import { extractFileChange, type FileChange } from '../lib/diff';
import { agentScreenOf, type AgentScreen } from '../lib/agentScreen';
import { mergeChildSessionSpawn } from '../lib/childSessionEvents';
import { classifyEvent, needsItsCall } from '../lib/transcript';
import { mergeToolCall, toolCallIndexKey } from '../lib/transcriptIngestion';
import {
  hasTodoPayload,
  isChildSessionTool,
  isImageGenerationTool,
  isScriptTool,
  isQuestionTool,
} from '../lib/tools';
import type { TranscriptEvent, TranscriptTurnOutline } from '@droidex/protocol';
import { canvasArtifactRows, type CanvasArtifactItem } from './chatFeedArtifacts';
import type { TurnChangesItem } from './TurnChangesRow';
import type { TurnPullRequestItem } from './pullRequestTurn';
import { eventsOf, splitSpawns } from './transcript/spawns';

// A status line that signals compaction is in progress (not the completion
// line). Match the active gerund ("Compacting conversation...") specifically so
// terminal lines ("Compaction complete.", "Nothing to compact.") and rejections
// ("Cannot compact while a turn is active.") don't keep the shimmer running.
export function isCompactingStatus(text?: string): boolean {
  const t = text ?? '';
  return /compacting/i.test(t) && !/complete/i.test(t);
}

// A status line that signals compaction finished.
export function isCompactionCompleteStatus(text?: string): boolean {
  const t = text ?? '';
  return /compact/i.test(t) && /complete/i.test(t);
}

// The divider a finished compaction leaves: the daemon's automatic marker or
// the manual completion line.
export function isCompactionDivider(event: TranscriptEvent): boolean {
  return event.kind === 'compaction' || isCompactionCompleteStatus(event.text);
}

export function isSettingsStatus(event: TranscriptEvent): boolean {
  return (event.modelSwitch ?? event.newSetting) !== undefined;
}

// A steer is the user's bubble inside a running turn, not the start of a new
// one: the work around it is the same turn.
function isSteeredPrompt(event: TranscriptEvent): boolean {
  return event.author === 'user' && event.steered === true;
}

// A prompt that opens a turn, not a steer into a running one.
function isNewPrompt(event: TranscriptEvent): boolean {
  return event.author === 'user' && !isSteeredPrompt(event);
}

// A prompt or the user's own model switch opens a new turn of the chat. A switch
// the harness made by itself can land mid-reply, and a steer joins the turn it
// was sent into.
export function startsTurn(event: TranscriptEvent): boolean {
  if (event.author === 'user') return !isSteeredPrompt(event);
  return event.modelSwitch !== undefined && event.modelSwitch.cause === undefined;
}

// Whether `next` is the tool_result produced by the `call` event. Result events
// carry no usable `toolName` (the live SDK emits "" and history reads the empty
// result name), so classification cannot identify them; correlate by toolUseId
// instead. When either side has an id, require an exact match so a call never
// swallows an unrelated result (replayed transcripts batch several calls before
// their results); fall back to adjacency only when neither side has an id (the
// live stream emits each result immediately after its call).
export function isResultFor(call: TranscriptEvent, next: TranscriptEvent | undefined): boolean {
  if (next?.kind !== 'tool_result') return false;
  // A failed result must always surface so the user sees the failure, even when
  // it correlates to the call we are otherwise hiding (e.g. a failed TodoWrite).
  if (next.isError) return false;
  if (call.toolUseId || next.toolUseId) return callKey(call) === callKey(next);
  return true;
}

function eventAfter(events: TranscriptEvent[], index: number): TranscriptEvent | undefined {
  return index + 1 < events.length ? events[index + 1] : undefined;
}

// Codex's own retry progress, and nothing else: a failure that merely starts
// with the word must keep its own row.
function isReconnectNotice(event: TranscriptEvent): boolean {
  return (
    event.kind === 'error' &&
    /^(error:\s*)?reconnecting\.{3}\s*(\d+\/\d+|waiting for network)\s*$/i.test(
      event.text?.trim() ?? '',
    )
  );
}

/* ── Feed model ── */
// `pending` while the edit's call has no result yet, so a live row can say
// "Editing" until the file is written.
export interface FeedChange {
  event: TranscriptEvent;
  change: FileChange;
  pending?: boolean;
}

/** An image the agent generated: its call, and the result once it is made. */
export interface GeneratedImage {
  event: TranscriptEvent;
  result?: TranscriptEvent;
}

export type FeedItem =
  // `clamped`: a report written mid-turn that stays out of the turn's fold,
  // shown as a short preview that opens in place.
  | { type: 'message'; key: string; event: TranscriptEvent; clamped?: boolean }
  | { type: 'thinking'; key: string; event: TranscriptEvent; durationMs?: number }
  | { type: 'status'; key: string; event: TranscriptEvent }
  // attempts counts consecutive connection retries folded into this one row.
  | { type: 'error'; key: string; event: TranscriptEvent; attempts?: number }
  | ({ type: 'diff'; key: string } & FeedChange)
  | { type: 'diffs'; key: string; changes: FeedChange[] }
  | { type: 'child_session'; key: string; event: TranscriptEvent }
  // One contiguous run of Task spawns (a turn's subagent wave); rendered as a
  // single subagents dock card scoped to just these spawns.
  | { type: 'child_sessions'; key: string; events: TranscriptEvent[] }
  // Images the agent generated one after another: their own place in the
  // assistant's column, never folded into the tool run, so the generating state
  // is visible while it runs.
  | { type: 'generated_images'; key: string; images: GeneratedImage[] }
  | { type: 'tools'; key: string; events: TranscriptEvent[] }
  // The browser page, Mac app or simulator a turn worked in: one card for each,
  // holding the turn's calls there and their results. The calls stay in their
  // tool rows.
  // `ended` once a later turn has begun: the card's work is over then.
  | {
      type: 'screen';
      key: string;
      screen: AgentScreen;
      events: TranscriptEvent[];
      ended: boolean;
    }
  // `runningSince` is set while the fold still belongs to the running turn.
  | {
      type: 'worked';
      key: string;
      items: FeedItem[];
      durationMs: number;
      runningSince?: number;
      /** The step a running fold ends on, while nothing follows it below. */
      step?: string;
      /** The turn has said something already, which stands below it. */
      isAbove?: boolean;
      /** What the fold holds when it is not one turn's work. */
      label?: string;
    }
  | CanvasArtifactItem
  | TurnChangesItem
  | TurnPullRequestItem
  | { type: 'turn_skeleton'; key: string; outline: TranscriptTurnOutline };

// Extraction is cached per tool-args object, so unchanged edits compare equal
// by identity before any diff line is read.
function sameFileChange(a: FileChange, b: FileChange): boolean {
  if (a === b) return true;
  return (
    a.path === b.path &&
    a.verb === b.verb &&
    a.added === b.added &&
    a.removed === b.removed &&
    a.ops.length === b.ops.length &&
    a.ops.every((op, i) => op.type === b.ops[i].type && op.text === b.ops[i].text)
  );
}

function sameRefs<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

function sameFeedChanges(a: readonly FeedChange[], b: readonly FeedChange[]): boolean {
  return (
    a.length === b.length &&
    a.every((change, i) => change.event === b[i].event && change.pending === b[i].pending)
  );
}

type SingleEventFeedItem = Extract<
  FeedItem,
  {
    type:
      | 'message'
      | 'status'
      | 'child_session'
      | 'thinking'
      | 'error'
      | 'diff'
      | 'canvas_artifact';
  }
>;

type GroupFeedItem = Exclude<FeedItem, SingleEventFeedItem>;

const SINGLE_EVENT_TYPES: ReadonlySet<string> = new Set([
  'message',
  'status',
  'child_session',
  'thinking',
  'error',
  'diff',
  'canvas_artifact',
]);

function isSingleEventItem(item: FeedItem): item is SingleEventFeedItem {
  return SINGLE_EVENT_TYPES.has(item.type);
}

function singleEventExtraKey(item: SingleEventFeedItem): unknown {
  switch (item.type) {
    case 'thinking':
      return item.durationMs;
    case 'error':
      return item.attempts;
    case 'diff':
      return item.pending;
    case 'canvas_artifact':
      return item.activity.revisionId;
    case 'message':
      return item.clamped;
    case 'status':
    case 'child_session':
      return undefined;
  }
}

function sameSingleEventItem(a: SingleEventFeedItem, b: SingleEventFeedItem): boolean {
  return a.event === b.event && singleEventExtraKey(a) === singleEventExtraKey(b);
}

function sameWorkedItem(
  a: Extract<FeedItem, { type: 'worked' }>,
  b: Extract<FeedItem, { type: 'worked' }>,
): boolean {
  return (
    a.durationMs === b.durationMs &&
    a.runningSince === b.runningSince &&
    a.label === b.label &&
    a.step === b.step &&
    a.isAbove === b.isAbove &&
    a.items.length === b.items.length &&
    a.items.every((item, i) => sameFeedEvents(item, b.items[i]))
  );
}

function sameTurnChangesItem(a: TurnChangesItem, b: TurnChangesItem): boolean {
  return (
    a.tailEventId === b.tailEventId &&
    a.files.length === b.files.length &&
    a.files.every((file, i) => sameFileChange(file, b.files[i]))
  );
}

function sameScreenItem(
  a: Extract<FeedItem, { type: 'screen' }>,
  b: Extract<FeedItem, { type: 'screen' }>,
): boolean {
  return a.screen === b.screen && a.ended === b.ended && sameRefs(a.events, b.events);
}

function sameGeneratedImages(a: readonly GeneratedImage[], b: readonly GeneratedImage[]): boolean {
  return (
    a.length === b.length &&
    a.every((image, i) => image.event === b[i].event && image.result === b[i].result)
  );
}

type ListFeedItem = Extract<
  GroupFeedItem,
  { type: 'tools' | 'child_sessions' | 'diffs' | 'screen' | 'generated_images' }
>;

function sameListFeedItem(a: ListFeedItem, b: GroupFeedItem): boolean {
  switch (a.type) {
    case 'tools':
    case 'child_sessions':
      return b.type === a.type && sameRefs(a.events, b.events);
    case 'diffs':
      return b.type === 'diffs' && sameFeedChanges(a.changes, b.changes);
    case 'screen':
      return b.type === 'screen' && sameScreenItem(a, b);
    case 'generated_images':
      return b.type === 'generated_images' && sameGeneratedImages(a.images, b.images);
  }
}

function samePullRequestItem(a: TurnPullRequestItem, b: TurnPullRequestItem): boolean {
  return a.url === b.url && a.tailEventId === b.tailEventId && a.action === b.action;
}

function sameGroupFeedItem(a: GroupFeedItem, b: GroupFeedItem): boolean {
  if (a.type === 'turn_skeleton') return b.type === 'turn_skeleton' && a.outline === b.outline;
  if (a.type === 'worked') return b.type === 'worked' && sameWorkedItem(a, b);
  if (a.type === 'turnChanges') return b.type === 'turnChanges' && sameTurnChangesItem(a, b);
  if (a.type === 'pullRequest') return b.type === 'pullRequest' && samePullRequestItem(a, b);
  return sameListFeedItem(a, b);
}

// Two feed items render identically when they wrap the same underlying transcript
// event objects. The store keeps prior events referentially stable and only swaps
// the streaming tail event for a new object, so this ref check is enough: every
// other FeedItem field (diff stats, durations, summaries) is a pure function of
// these events. turnChanges and pullRequest are derived on each rebuild, so those
// rows compare by value rather than object identity.
export function sameFeedEvents(a: FeedItem, b: FeedItem): boolean {
  if (a.type !== b.type || a.key !== b.key) return false;
  if (isSingleEventItem(a)) return isSingleEventItem(b) && sameSingleEventItem(a, b);
  return !isSingleEventItem(b) && sameGroupFeedItem(a, b);
}

// Collect the files a turn's run edited, folding repeated edits to the same
// path into its latest captured change. Order follows first touch. The changes
// stay lazy: nothing here reads their diff lines, so folding a turn never
// forces the computation.
export function collectTurnFiles(run: FeedItem[]): FileChange[] {
  const byPath = new Map<string, FileChange>();
  for (const it of run) {
    if (it.type === 'diff') byPath.set(it.change.path, it.change);
    else if (it.type === 'diffs') {
      for (const entry of it.changes) byPath.set(entry.change.path, entry.change);
    }
  }
  return [...byPath.values()];
}

// Artifacts the SDK persists when the user stops a run: a failed tool_result for
// each in-flight tool ("… cancelled by user") plus a "Request interrupted/
// cancelled by user" note. A user Stop is not a failure, so these are hidden
// from the feed — both live and on replay.
export function isCancellationArtifact(e: TranscriptEvent): boolean {
  const text = (e.text ?? '').trim();
  if (!text) return false;
  if (e.isError && /cancell?ed by user/i.test(text)) return true;
  return /^request (interrupted|cancell?ed) by user\.?$/i.test(text);
}

export interface BuildFeedOptions {
  // Render child-session spawns as cards/lines instead of plain tool calls.
  childSessionCards?: boolean;
  // Group each contiguous run of spawns into one wave item for the dock card.
  groupChildSessions?: boolean;
}

// A turn's calls on one screen and their results, and whether a later turn has begun.
interface ScreenTurn {
  screen: AgentScreen;
  events: TranscriptEvent[];
  ended: boolean;
}

interface FeedRelations {
  imageResults: Map<string, TranscriptEvent>;
  callOfResult: Map<TranscriptEvent, TranscriptEvent>;
  resultOfCall: Map<TranscriptEvent, TranscriptEvent>;
  // Every call's own result, failed ones too.
  answerOfCall: Map<TranscriptEvent, TranscriptEvent>;
  answeredToolUseIds: Set<string>;
  screenTurns: Map<TranscriptEvent, ScreenTurn>;
  isSubagentPoll: (event: TranscriptEvent) => boolean;
  isCardResult: (event: TranscriptEvent) => boolean;
}

function indexCardResultIds(
  events: readonly TranscriptEvent[],
  childSessionCards: boolean,
  isSubagentPoll: (event: TranscriptEvent) => boolean,
): { cardResultIds: Set<string>; imageResultIds: Set<string> } {
  const cardResultIds = new Set<string>();
  const imageResultIds = new Set<string>();
  for (const e of events) {
    if (e.kind !== 'tool_call' || !e.toolUseId) continue;
    // Subagent spawns/polls, image generation, and TodoWrite plan updates each
    // render their own card or are pure orchestration noise, so their
    // successful tool_result rows are correlated by id and dropped wherever
    // they land (while failed results still surface).
    if (
      (childSessionCards && isChildSessionTool(e.toolName, e.toolArgs)) ||
      isSubagentPoll(e) ||
      classifyEvent(e) === 'plan_update'
    ) {
      cardResultIds.add(toolCallIndexKey(e.sourceSessionId, e.toolUseId));
    } else if (isImageGenerationTool(e.toolName)) {
      cardResultIds.add(toolCallIndexKey(e.sourceSessionId, e.toolUseId));
      imageResultIds.add(toolCallIndexKey(e.sourceSessionId, e.toolUseId));
    }
  }
  return { cardResultIds, imageResultIds };
}

function indexCallResults(
  events: readonly TranscriptEvent[],
  imageResultIds: ReadonlySet<string>,
): Pick<
  FeedRelations,
  'callOfResult' | 'resultOfCall' | 'answerOfCall' | 'answeredToolUseIds' | 'imageResults'
> {
  const latestCall = new Map<string, TranscriptEvent>();
  const callOfResult = new Map<TranscriptEvent, TranscriptEvent>();
  const resultOfCall = new Map<TranscriptEvent, TranscriptEvent>();
  const answerOfCall = new Map<TranscriptEvent, TranscriptEvent>();
  const answeredToolUseIds = new Set<string>();
  const imageResults = new Map<string, TranscriptEvent>();
  for (const e of events) {
    const key = callKey(e);
    if (!key) continue;
    if (e.kind === 'tool_call') latestCall.set(key, e);
    if (e.kind !== 'tool_result') continue;
    answeredToolUseIds.add(key);
    if (imageResultIds.has(key)) imageResults.set(key, e);
    const call = latestCall.get(key);
    if (!call) continue;
    answerOfCall.set(call, e);
    if (e.isError) continue;
    callOfResult.set(e, call);
    resultOfCall.set(call, e);
  }
  return { callOfResult, resultOfCall, answerOfCall, answeredToolUseIds, imageResults };
}

// Each turn's calls on a screen and their results, in transcript order, under
// the turn's first call there. A result carries no tool name and can land in a
// later turn, so it joins its call's turn by id; one with no id belongs to
// the call right before it. A model switch ends a turn as a prompt does.
export function indexScreenTurns(
  events: readonly TranscriptEvent[],
): Map<TranscriptEvent, ScreenTurn> {
  const screenTurns = new Map<TranscriptEvent, ScreenTurn>();
  const turnOfCall = new Map<string, ScreenTurn>();
  const current = new Map<AgentScreen, ScreenTurn>();
  const joinTurn = (call: TranscriptEvent, screen: AgentScreen): ScreenTurn => {
    let turn = current.get(screen);
    if (!turn) {
      turn = { screen, events: [], ended: false };
      current.set(screen, turn);
      screenTurns.set(call, turn);
    }
    turn.events.push(call);
    const key = callKey(call);
    if (key) turnOfCall.set(key, turn);
    return turn;
  };
  let justCalled: ScreenTurn | undefined;
  for (const e of events) {
    if (e.kind === 'tool_result') {
      const key = callKey(e);
      (key ? turnOfCall.get(key) : justCalled)?.events.push(e);
    } else if (startsTurn(e)) {
      for (const turn of current.values()) turn.ended = true;
      current.clear();
    }
    const screen = e.kind === 'tool_call' ? agentScreenOf(e) : null;
    justCalled = screen ? joinTurn(e, screen) : undefined;
  }
  return screenTurns;
}

function indexFeedRelations(
  events: readonly TranscriptEvent[],
  childSessionCards: boolean,
  groupChildSessions: boolean,
): FeedRelations {
  // A call is agent bookkeeping only when the provider said which agent it is
  // about. The same tool names also read and stop background commands, and the
  // feed cannot tell those apart from the name.
  const isSubagentPoll = (event: TranscriptEvent) =>
    groupChildSessions && event.kind === 'tool_call' && Boolean(event.pollsChildSessionId);
  const { cardResultIds, imageResultIds } = indexCardResultIds(
    events,
    childSessionCards,
    isSubagentPoll,
  );
  const isCardResult = (event: TranscriptEvent) =>
    event.kind === 'tool_result' && cardResultIds.has(callKey(event) ?? '');
  return {
    ...indexCallResults(events, imageResultIds),
    screenTurns: indexScreenTurns(events),
    isSubagentPoll,
    isCardResult,
  };
}

interface FeedBuildState {
  events: TranscriptEvent[];
  items: FeedItem[];
  artifactCards: ReadonlyMap<TranscriptEvent, CanvasArtifactItem>;
  relations: FeedRelations;
  claimed: Set<TranscriptEvent>;
  scriptSteps: ReadonlySet<TranscriptEvent>;
  childSessionIndex: Map<string, number>;
  retired: Set<FeedItem>;
  compacting: FeedItem | undefined;
  childSessionCards: boolean;
  groupChildSessions: boolean;
}

function collectFileEditRun(
  state: FeedBuildState,
  startIndex: number,
  initialChange: FileChange,
): number {
  const { events, items, artifactCards, relations } = state;
  // Snapshots of one edit were already folded into a single call by buildFeed.
  const changes: FeedChange[] = [];
  const addChange = (event: TranscriptEvent, change: FileChange) => {
    const entry: FeedChange = { event, change };
    const key = callKey(event);
    if (key && !relations.answeredToolUseIds.has(key)) entry.pending = true;
    changes.push(entry);
  };
  const firstEvent = events[startIndex];
  addChange(firstEvent, initialChange);
  let i = startIndex + 1;
  while (i < events.length) {
    const next = events[i];
    if (next.kind === 'tool_result') {
      if (next.isError || artifactCards.has(next)) break;
      i++;
      continue;
    }
    if (next.kind !== 'tool_call') break;
    const nextChange = extractFileChange(next.toolName, next.toolArgs);
    if (!nextChange) break;
    addChange(next, nextChange);
    i++;
  }
  if (changes.length === 1) items.push({ type: 'diff', key: changes[0].event.id, ...changes[0] });
  else items.push({ type: 'diffs', key: `diffs-${firstEvent.id}`, changes });
  return i;
}

function appendChildSessionItem(state: FeedBuildState, event: TranscriptEvent): void {
  const { items, childSessionIndex, groupChildSessions } = state;
  const key = event.toolUseId ?? event.id;
  const at = childSessionIndex.get(key);
  if (at !== undefined) {
    const current = items[at];
    if (current.type === 'child_sessions') {
      items[at] = {
        ...current,
        events: current.events.map((entry) =>
          (entry.toolUseId ?? entry.id) === key ? mergeChildSessionSpawn(entry, event) : entry,
        ),
      };
    } else if (current.type === 'child_session') {
      items[at] = { ...current, event: mergeChildSessionSpawn(current.event, event) };
    }
    return;
  }
  if (!groupChildSessions) {
    childSessionIndex.set(key, items.length);
    items.push({ type: 'child_session', key: `child-session-${key}`, event });
    return;
  }
  const prevIdx = items.length - 1;
  const prev = prevIdx >= 0 ? items[prevIdx] : undefined;
  if (prev?.type === 'child_sessions') {
    childSessionIndex.set(key, prevIdx);
    items[prevIdx] = { ...prev, events: [...prev.events, event] };
  } else {
    childSessionIndex.set(key, items.length);
    items.push({ type: 'child_sessions', key: `child-sessions-${key}`, events: [event] });
  }
}

function appendErrorItem(items: FeedItem[], event: TranscriptEvent): void {
  // A harness retrying its connection reports every attempt; one row that
  // keeps the latest state reads the same and leaves the work visible.
  const last = items.at(-1);
  if (last?.type === 'error' && isReconnectNotice(last.event) && isReconnectNotice(event)) {
    items[items.length - 1] = { ...last, event, attempts: (last.attempts ?? 1) + 1 };
  } else {
    items.push({ type: 'error', key: event.id, event });
  }
}

function appendStatusItem(state: FeedBuildState, event: TranscriptEvent): void {
  const item: FeedItem = { type: 'status', key: event.id, event };
  // A finished compaction retires its own "Compacting…" line, which would
  // otherwise linger above the divider as if still running.
  if (isCompactionDivider(event) && state.compacting) {
    state.retired.add(state.compacting);
    state.compacting = undefined;
  } else if (isCompactingStatus(event.text)) {
    state.compacting = item;
  }
  state.items.push(item);
}

function appendImageGenerationItem(state: FeedBuildState, event: TranscriptEvent): void {
  const result = state.relations.imageResults.get(callKey(event) ?? '');
  if (result) state.claimed.add(result);
  const image: GeneratedImage = result ? { event, result } : { event };
  state.items.push({ type: 'generated_images', key: event.id, images: [image] });
}

function skipAdjacentResult(
  events: TranscriptEvent[],
  call: TranscriptEvent,
  nextIndex: number,
): number {
  return isResultFor(call, events[nextIndex]) ? nextIndex + 1 : nextIndex;
}

function tryConsumeSpecialToolCall(state: FeedBuildState, index: number): number | undefined {
  const ev = state.events[index];
  if (ev.kind !== 'tool_call') return undefined;
  const change = extractFileChange(ev.toolName, ev.toolArgs);
  if (change) return collectFileEditRun(state, index, change);
  if (state.relations.isSubagentPoll(ev)) return skipAdjacentResult(state.events, ev, index + 1);
  if (isImageGenerationTool(ev.toolName)) {
    appendImageGenerationItem(state, ev);
    return index + 1;
  }
  if (state.childSessionCards && isChildSessionTool(ev.toolName, ev.toolArgs)) {
    appendChildSessionItem(state, ev);
    return skipAdjacentResult(state.events, ev, index + 1);
  }
  return undefined;
}

type ToolGroupStep = 'push' | 'skip' | 'break';

function classifyToolResultStep(
  state: FeedBuildState,
  event: TranscriptEvent,
  group: readonly TranscriptEvent[],
): ToolGroupStep {
  if (state.relations.isCardResult(event)) return event.isError ? 'break' : 'skip';
  if (state.claimed.has(event)) return 'skip';
  const owner = state.relations.callOfResult.get(event);
  if (owner) return group.includes(owner) ? 'push' : 'skip';
  return needsItsCall(event) && !event.images?.length ? 'skip' : 'push';
}

function classifyToolCallStep(state: FeedBuildState, event: TranscriptEvent): ToolGroupStep {
  if (isImageGenerationTool(event.toolName)) return 'break';
  if (state.childSessionCards && isChildSessionTool(event.toolName, event.toolArgs)) return 'break';
  if (state.relations.isSubagentPoll(event)) return 'skip';
  return extractFileChange(event.toolName, event.toolArgs) ? 'break' : 'push';
}

function classifyToolGroupEvent(
  state: FeedBuildState,
  event: TranscriptEvent,
  group: readonly TranscriptEvent[],
): ToolGroupStep {
  if (state.scriptSteps.has(event)) return 'push';
  if (event.kind === 'tool_result') return classifyToolResultStep(state, event, group);
  if (state.artifactCards.has(event) || event.kind !== 'tool_call') return 'break';
  return classifyToolCallStep(state, event);
}

function reclaimSplitResults(state: FeedBuildState, group: TranscriptEvent[]): void {
  // Reclaim any successful result whose call is in this group but was separated
  // from it (e.g. a child session spawn broke the group before the result landed).
  for (const call of group) {
    // A question can be dismissed turns after it was asked, which is no failure.
    const { resultOfCall, answerOfCall } = state.relations;
    const result = (isQuestionTool(call.toolName) ? answerOfCall : resultOfCall).get(call);
    if (!result || group.includes(result) || state.claimed.has(result)) continue;
    if (state.relations.isCardResult(result)) continue;
    group.push(result);
    state.claimed.add(result);
  }
}

function collectToolGroup(state: FeedBuildState, startIndex: number): number {
  const group: TranscriptEvent[] = [];
  let i = startIndex;
  while (i < state.events.length) {
    const step = classifyToolGroupEvent(state, state.events[i], group);
    if (step === 'break') break;
    if (step === 'push') group.push(state.events[i]);
    i++;
  }
  if (group.length === 0) return startIndex + 1;
  reclaimSplitResults(state, group);
  // A chat it started stays in the turn, and the calls around that fold with the work.
  const { spawns, remaining } = splitSpawns(dedupePlanUpdates(group));
  for (const events of [remaining, spawns.flatMap(eventsOf)])
    if (events.length > 0) state.items.push({ type: 'tools', key: events[0].id, events });
  for (const call of group) {
    const turn = state.relations.screenTurns.get(call);
    if (turn) state.items.push({ type: 'screen', key: `screen-${call.id}`, ...turn });
  }
  return i;
}

function appendThinkingItem(state: FeedBuildState, index: number, ev: TranscriptEvent): void {
  const end = ev.endTs ?? eventAfter(state.events, index)?.ts;
  state.items.push({
    type: 'thinking',
    key: ev.id,
    event: ev,
    durationMs: end !== undefined ? Math.max(0, end - ev.ts) : undefined,
  });
}

function appendMessageItem(state: FeedBuildState, ev: TranscriptEvent): void {
  if (ev.author === 'user' && !isSteeredPrompt(ev)) state.compacting = undefined;
  state.items.push({ type: 'message', key: ev.id, event: ev });
}

function tryConsumeSingleEvent(state: FeedBuildState, index: number): boolean {
  const ev = state.events[index];
  if (ev.author === 'user' || ev.kind === 'text') {
    appendMessageItem(state, ev);
    return true;
  }
  if (ev.kind === 'thinking') {
    appendThinkingItem(state, index, ev);
    return true;
  }
  if (ev.kind === 'compaction' || ev.kind === 'status') {
    appendStatusItem(state, ev);
    return true;
  }
  if (ev.kind === 'error' || (ev.isError && state.relations.isCardResult(ev))) {
    appendErrorItem(state.items, ev);
    return true;
  }
  return false;
}

function consumeFeedEvent(state: FeedBuildState, index: number): number {
  const ev = state.events[index];
  const card = state.artifactCards.get(ev);
  if (card) {
    state.items.push(card);
    return index + 1;
  }
  if (ev.kind === 'tool_result' && state.claimed.has(ev)) return index + 1;
  if (state.relations.isCardResult(ev) && !ev.isError) return index + 1;
  if (tryConsumeSingleEvent(state, index)) return index + 1;
  return tryConsumeSpecialToolCall(state, index) ?? collectToolGroup(state, index);
}

/* A Droid script's steps are the calls it made from inside it. Each step and
   its own result follow their script wherever they landed, so a thinking line
   between them never splits a script. A step with a surface of its own, such
   as an edit's diff or a Canvas card, stays where it is and keeps it. */
function placeScriptSteps(state: FeedBuildState): {
  events: TranscriptEvent[];
  steps: Set<TranscriptEvent>;
} {
  const { events } = state;
  const steps = new Set<TranscriptEvent>();
  if (!events.some(isScriptCall)) return { events, steps };
  // A step belongs to the latest script call with its parent id, so a script
  // id reused in a later turn never collects the earlier script's steps.
  const latestScript = new Map<string, TranscriptEvent>();
  const stepsOf = new Map<TranscriptEvent, TranscriptEvent[]>();
  for (const e of events) {
    const key = isScriptCall(e) ? callKey(e) : undefined;
    if (key) latestScript.set(key, e);
    const script = isPlainStep(state, e) ? latestScript.get(parentKey(e)) : undefined;
    if (!script) continue;
    const answer = state.relations.answerOfCall.get(e);
    const own = answer ? [e, answer] : [e];
    appendTo(stepsOf, script, own);
    for (const step of own) steps.add(step);
  }
  if (steps.size === 0) return { events, steps };
  return { events: withStepsAfterScripts(events, steps, stepsOf), steps };
}

function isScriptCall(e: TranscriptEvent): boolean {
  return e.kind === 'tool_call' && Boolean(e.toolUseId) && isScriptTool(e.toolName);
}

// Tool ids are only unique within the source that issued them, so every
// pairing and lookup of a result uses this key, never the bare id.
function callKey(e: TranscriptEvent): string | undefined {
  return e.toolUseId ? toolCallIndexKey(e.sourceSessionId, e.toolUseId) : undefined;
}

function appendTo<K, V>(map: Map<K, V[]>, key: K, values: V[]): void {
  const list = map.get(key);
  if (list) list.push(...values);
  else map.set(key, values);
}

function parentKey(e: TranscriptEvent): string {
  return toolCallIndexKey(e.sourceSessionId, e.parentToolUseId ?? '');
}

function isPlainStep(state: FeedBuildState, e: TranscriptEvent): boolean {
  if (e.kind !== 'tool_call' || !e.parentToolUseId || state.artifactCards.has(e)) return false;
  const answer = state.relations.answerOfCall.get(e);
  if (answer && state.artifactCards.has(answer)) return false;
  return classifyToolCallStep(state, e) === 'push';
}

function withStepsAfterScripts(
  events: TranscriptEvent[],
  steps: ReadonlySet<TranscriptEvent>,
  stepsOf: ReadonlyMap<TranscriptEvent, TranscriptEvent[]>,
): TranscriptEvent[] {
  const placed: TranscriptEvent[] = [];
  for (const e of events) {
    if (steps.has(e)) continue;
    placed.push(e, ...(stepsOf.get(e) ?? []));
  }
  return placed;
}

export function buildFeed(
  events: TranscriptEvent[],
  { childSessionCards = false, groupChildSessions = false }: BuildFeedOptions = {},
): FeedItem[] {
  // Fold before cancellations go, so a cancelled call's result still closes it.
  const artifacts = canvasArtifactRows(
    foldRepeatedToolCalls(events).filter((e) => !isCancellationArtifact(e) && !e.pullRequestUpdate),
  );
  const state: FeedBuildState = {
    events: artifacts.events,
    items: [],
    artifactCards: artifacts.cards,
    relations: indexFeedRelations(artifacts.events, childSessionCards, groupChildSessions),
    claimed: new Set(),
    scriptSteps: new Set(),
    childSessionIndex: new Map(),
    retired: new Set(),
    compacting: undefined,
    childSessionCards,
    groupChildSessions,
  };
  // Relations pair by identity, so they hold after the steps move.
  const script = placeScriptSteps(state);
  state.events = script.events;
  state.scriptSteps = script.steps;
  let index = 0;
  while (index < state.events.length) {
    index = consumeFeedEvent(state, index);
  }
  return state.retired.size ? state.items.filter((item) => !state.retired.has(item)) : state.items;
}

function isPlanUpdateCall(event: TranscriptEvent): boolean {
  return event.kind === 'tool_call' && classifyEvent(event) === 'plan_update';
}

function isSupersededPlanResult(
  event: TranscriptEvent,
  supersededIds: ReadonlySet<string>,
): boolean {
  return (
    event.kind === 'tool_result' &&
    !event.isError &&
    Boolean(event.toolUseId && supersededIds.has(event.toolUseId))
  );
}

// Restored history can hold one call several times under the same id (Devin
// saves each progress update of a command). Fold a repeat into the open call,
// as live ingestion does, so it shows once and its one result finishes it. A
// call that already has its result is closed: a later call reusing the id is new.
function foldRepeatedToolCalls(events: TranscriptEvent[]): TranscriptEvent[] {
  // Live ingestion already folds repeats, so most feeds have none: return them
  // untouched, keeping each event's identity for the memoised rows.
  if (!hasRepeatedToolCall(events)) return events;
  const open = new Map<string, number>();
  const out: TranscriptEvent[] = [];
  for (const e of events) {
    // A new prompt closes calls a stopped turn left unanswered. A model switch
    // also opens a turn, but a call can run across it.
    if (isNewPrompt(e)) open.clear();
    const key = e.toolUseId && toolCallIndexKey(e.sourceSessionId, e.toolUseId);
    if (key && e.kind === 'tool_result') open.delete(key);
    if (!key || e.kind !== 'tool_call') {
      out.push(e);
      continue;
    }
    const at = open.get(key);
    if (at === undefined) {
      open.set(key, out.length);
      out.push(e);
      continue;
    }
    out[at] = mergeToolCall(out[at], e);
  }
  return out;
}

function hasRepeatedToolCall(events: readonly TranscriptEvent[]): boolean {
  const ids = new Set<string>();
  for (const e of events) {
    if (e.kind !== 'tool_call' || !e.toolUseId) continue;
    if (ids.has(e.toolUseId)) return true;
    ids.add(e.toolUseId);
  }
  return false;
}

// Repeated TodoWrite calls in one activity group are noise (#20): keep only the
// latest plan snapshot and drop the superseded ones (and their empty results).
function dedupePlanUpdates(events: TranscriptEvent[]): TranscriptEvent[] {
  const plans = events.filter(isPlanUpdateCall);
  if (plans.length <= 1) return events;
  // A partial tool_call_delta normalizes as a plan_update carrying the tool name
  // but no `todos` payload; prefer the latest plan that carries a real payload.
  const withPayload = plans.filter((p) => hasTodoPayload(p.toolArgs));
  const keepId = (withPayload.at(-1) ?? plans[plans.length - 1]).id;
  const supersededIds = new Set(
    plans
      .filter((plan) => plan.id !== keepId && plan.toolUseId)
      .map((plan) => plan.toolUseId ?? ''),
  );
  const out: TranscriptEvent[] = [];
  for (let j = 0; j < events.length; j++) {
    const e = events[j];
    if (isPlanUpdateCall(e) && e.id !== keepId) {
      if (!e.toolUseId && isResultFor(e, events[j + 1])) j++;
      continue;
    }
    if (isSupersededPlanResult(e, supersededIds)) continue;
    out.push(e);
  }
  return out;
}
