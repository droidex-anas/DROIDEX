import { extractFileChange, type FileChange } from '../lib/diff';
import { browserToolOf } from '../lib/browserTools';
import { mergeChildSessionSpawn } from '../lib/childSessions';
import { classifyEvent } from '../lib/transcript';
import { hasTodoPayload, isChildSessionTool, isImageGenerationTool } from '../lib/tools';
import type { TranscriptEvent, TranscriptTurnOutline } from '@droidex/protocol';
import { canvasArtifactRows, type CanvasArtifactItem } from './chatFeedArtifacts';
import type { TurnChangesItem } from './TurnChangesRow';
import type { TurnPullRequestItem } from './TurnPullRequestCard';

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
  return event.modelSwitch !== undefined;
}

// A steer is the user's bubble inside a running turn, not the start of a new
// one: the work around it is the same turn.
function isSteeredPrompt(event: TranscriptEvent): boolean {
  return event.author === 'user' && event.steered === true;
}

// A prompt or a settings change opens a new turn of the chat. A switch the
// harness made by itself can land mid-reply, so only the user's own switch
// opens a turn, and a steer joins the turn it was sent into.
export function startsTurn(event: TranscriptEvent): boolean {
  if (event.author === 'user') return !isSteeredPrompt(event);
  return isSettingsStatus(event) && event.modelSwitch?.cause === undefined;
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
  if (call.toolUseId || next.toolUseId) return call.toolUseId === next.toolUseId;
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

export type FeedItem =
  | { type: 'message'; key: string; event: TranscriptEvent }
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
  // An image the agent generated: its own card in the assistant's column, never
  // folded into the tool run, so the generating state is visible while it runs.
  | { type: 'generated_image'; key: string; event: TranscriptEvent; result?: TranscriptEvent }
  | { type: 'tools'; key: string; events: TranscriptEvent[] }
  // The page a turn worked on in the browser: one card for the turn, holding
  // its browser calls and their results. The calls stay in their tool rows.
  // `ended` once a later turn has begun: the card's work is over then.
  | { type: 'browser'; key: string; events: TranscriptEvent[]; ended: boolean }
  // `runningSince` is set while the fold still belongs to the running turn.
  | {
      type: 'worked';
      key: string;
      items: FeedItem[];
      durationMs: number;
      runningSince?: number;
      /** The step a running fold ends on, while nothing follows it below. */
      step?: string;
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

// Two feed items render identically when they wrap the same underlying transcript
// event objects. The store keeps prior events referentially stable and only swaps
// the streaming tail event for a new object, so this ref check is enough: every
// other FeedItem field (diff stats, durations, summaries) is a pure function of
// these events. turnChanges and pullRequest are derived on each rebuild, so those
// rows compare by value rather than object identity.
export function sameFeedEvents(a: FeedItem, b: FeedItem): boolean {
  if (a.type !== b.type || a.key !== b.key) return false;
  if (a.type === 'turn_skeleton' && b.type === 'turn_skeleton') {
    return a.outline === b.outline;
  }
  if (a.type === 'tools' && b.type === 'tools') {
    return a.events.length === b.events.length && a.events.every((e, i) => e === b.events[i]);
  }
  if (a.type === 'diff' && b.type === 'diff') {
    return a.event === b.event && a.pending === b.pending;
  }
  if (a.type === 'diffs' && b.type === 'diffs') {
    return (
      a.changes.length === b.changes.length &&
      a.changes.every(
        (c, i) => c.event === b.changes[i].event && c.pending === b.changes[i].pending,
      )
    );
  }
  if (a.type === 'child_sessions' && b.type === 'child_sessions') {
    return a.events.length === b.events.length && a.events.every((e, i) => e === b.events[i]);
  }
  if (a.type === 'browser' && b.type === 'browser') {
    return (
      a.ended === b.ended &&
      a.events.length === b.events.length &&
      a.events.every((e, i) => e === b.events[i])
    );
  }
  if (a.type === 'worked' && b.type === 'worked') {
    return (
      a.durationMs === b.durationMs &&
      a.runningSince === b.runningSince &&
      a.step === b.step &&
      a.label === b.label &&
      a.items.length === b.items.length &&
      a.items.every((item, i) => sameFeedEvents(item, b.items[i]))
    );
  }
  if (a.type === 'turnChanges' && b.type === 'turnChanges') {
    return (
      a.tailEventId === b.tailEventId &&
      a.files.length === b.files.length &&
      a.files.every((file, i) => sameFileChange(file, b.files[i]))
    );
  }
  if (a.type === 'pullRequest' && b.type === 'pullRequest') {
    return a.tailEventId === b.tailEventId && a.action === b.action;
  }
  if (a.type === 'thinking' && b.type === 'thinking') {
    return a.event === b.event && a.durationMs === b.durationMs;
  }
  // The result is what turns the generating card into the image, and it arrives
  // while the item is still the live tail.
  if (a.type === 'generated_image' && b.type === 'generated_image') {
    return a.event === b.event && a.result === b.result;
  }
  // A folded retry row can gain an attempt while keeping its latest event.
  if (a.type === 'error' && b.type === 'error') {
    return a.event === b.event && a.attempts === b.attempts;
  }
  // A later write in the turn moves a card's pin while its event stays the first result.
  if (a.type === 'canvas_artifact' && b.type === 'canvas_artifact') {
    return a.event === b.event && a.activity.revisionId === b.activity.revisionId;
  }
  // message | status | child session each carry one event.
  return (a as { event: TranscriptEvent }).event === (b as { event: TranscriptEvent }).event;
}

// Collect the files a turn's run edited, folding repeated edits to the same
// path into its latest captured change. Order follows first touch. The changes
// stay lazy: nothing here reads their diff lines, so folding a turn never
// forces the computation.
export function collectTurnFiles(run: FeedItem[]): FileChange[] {
  const byPath = new Map<string, FileChange>();
  const consider = (c: FileChange) => {
    byPath.set(c.path, c);
  };
  for (const it of run) {
    if (it.type === 'diff') consider(it.change);
    else if (it.type === 'diffs')
      it.changes.forEach((c) => {
        consider(c.change);
      });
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
  if (/^request (interrupted|cancell?ed) by user\.?$/i.test(text)) return true;
  return false;
}

export interface BuildFeedOptions {
  // Render child-session spawns as cards/lines instead of plain tool calls.
  childSessionCards?: boolean;
  // Group each contiguous run of spawns into one wave item for the dock card.
  groupChildSessions?: boolean;
}

// A turn's browser calls and their results, and whether a later turn has begun.
interface BrowserTurn {
  events: TranscriptEvent[];
  ended: boolean;
}

export function buildFeed(
  events: TranscriptEvent[],
  { childSessionCards = false, groupChildSessions = false }: BuildFeedOptions = {},
): FeedItem[] {
  // Droid's own PR auto-fix news shows with the pull request, on its card, not as
  // a row. It lands mid-turn, so dropping it leaves the turn and its fold whole.
  const artifacts = canvasArtifactRows(
    events.filter((e) => !isCancellationArtifact(e) && !e.pullRequestUpdate),
  );
  events = artifacts.events;
  const items: FeedItem[] = [];
  // toolUseId → index of its spawn item, so streaming deltas collapse into one.
  const childSessionIndex = new Map<string, number>();
  // toolUseIds whose successful completion result must be dropped wherever it
  // lands: a child session spawn's result is represented by its card, and a plan
  // (TodoWrite) result is pure orchestration noise. History results carry no
  // toolName, and replay can batch a result into a different tool group than its
  // call (e.g. a child session spawn splits the group between a plan call and its
  // result), so adjacency/positional checks are not enough — correlate by id
  // across the whole feed. A *failed* such result is never dropped; it surfaces
  // as an error instead. Pre-scanned so it works regardless of call/result order.
  const childSessionResultIds = new Set<string>();
  const planResultIds = new Set<string>();
  // The image card speaks for its own result, success or failure alike; a stray
  // row would repeat the path or the reason twice.
  const imageResultIds = new Set<string>();
  const imageResults = new Map<string, TranscriptEvent>();
  // A call is agent bookkeeping only when the provider said which agent it is
  // about. The same tool names also read and stop background commands, and the
  // feed cannot tell those apart from the name.
  const isSubagentPoll = (e: TranscriptEvent) =>
    groupChildSessions && e.kind === 'tool_call' && Boolean(e.pollsChildSessionId);
  for (const e of events) {
    if (e.kind !== 'tool_call' || !e.toolUseId) continue;
    // Subagent polls (TaskOutput/TaskStop) belong to the wave card the same way a
    // spawn's own result does: the card reports the status they carry, and their
    // bodies are the subagent's output echoed back into the parent feed. Only the
    // grouped card speaks for them, so views that keep per-spawn lines keep them.
    if (childSessionCards && isChildSessionTool(e.toolName, e.toolArgs))
      childSessionResultIds.add(e.toolUseId);
    else if (isSubagentPoll(e)) childSessionResultIds.add(e.toolUseId);
    else if (isImageGenerationTool(e.toolName)) imageResultIds.add(e.toolUseId);
    else if (classifyEvent(e) === 'plan_update') planResultIds.add(e.toolUseId);
  }
  const isCardResult = (e: TranscriptEvent) =>
    e.kind === 'tool_result' &&
    !!e.toolUseId &&
    (childSessionResultIds.has(e.toolUseId) ||
      planResultIds.has(e.toolUseId) ||
      imageResultIds.has(e.toolUseId));
  // Each successful result and the call it answers, so a tools group can
  // reclaim a result split away from its call. Pulled results are marked
  // claimed and skipped when iteration later reaches them, instead of rendering
  // as a detached raw "Tool result". Tool-use ids can repeat across turns, so a
  // result answers the latest call before it.
  const latestCall = new Map<string, TranscriptEvent>();
  const callOfResult = new Map<TranscriptEvent, TranscriptEvent>();
  const resultOfCall = new Map<TranscriptEvent, TranscriptEvent>();
  const answeredToolUseIds = new Set<string>();
  for (const e of events) {
    if (e.kind === 'tool_call' && e.toolUseId) latestCall.set(e.toolUseId, e);
    if (e.kind !== 'tool_result' || !e.toolUseId) continue;
    answeredToolUseIds.add(e.toolUseId);
    if (imageResultIds.has(e.toolUseId)) imageResults.set(e.toolUseId, e);
    const call = latestCall.get(e.toolUseId);
    if (e.isError || !call) continue;
    callOfResult.set(e, call);
    resultOfCall.set(call, e);
  }
  const claimed = new Set<TranscriptEvent>();
  // This turn's "Compacting…" line still waiting for its completion, and the
  // lines already retired by one. A steer or a reply can land in between.
  let compacting: FeedItem | undefined;
  const retired = new Set<FeedItem>();
  // Each turn's browser calls and their results, in transcript order, under the
  // turn's first browser call. A result carries no tool name and can land in a
  // later turn, so it joins its call's turn by id; one with no id belongs to
  // the call right before it. A model switch ends a turn as a prompt does.
  const browserTurns = new Map<TranscriptEvent, BrowserTurn>();
  const browserTurnOfCall = new Map<string, BrowserTurn>();
  let browserTurn: BrowserTurn | null = null;
  let previous: TranscriptEvent | undefined;
  for (const e of events) {
    if (startsTurn(e)) {
      if (browserTurn) browserTurn.ended = true;
      browserTurn = null;
    } else if (e.kind === 'tool_call' && browserToolOf(e.toolName)) {
      if (!browserTurn) {
        browserTurn = { events: [], ended: false };
        browserTurns.set(e, browserTurn);
      }
      browserTurn.events.push(e);
      if (e.toolUseId) browserTurnOfCall.set(e.toolUseId, browserTurn);
    } else if (e.kind === 'tool_result') {
      const idless = previous?.kind === 'tool_call' && browserToolOf(previous.toolName);
      const turn = e.toolUseId ? browserTurnOfCall.get(e.toolUseId) : idless ? browserTurn : null;
      turn?.events.push(e);
    }
    previous = e;
  }
  let i = 0;
  while (i < events.length) {
    const ev = events[i];
    const card = artifacts.cards.get(ev);
    if (card) {
      items.push(card);
      i++;
      continue;
    }
    // A result reclaimed by an earlier group (its call was split from it by a
    // child session spawn) must not also start a new group here.
    if (ev.kind === 'tool_result' && claimed.has(ev)) {
      i++;
      continue;
    }
    // A successful child session/plan completion result is already represented by its
    // card or checklist (or is noise); drop it wherever it lands. Failed ones
    // fall through to the error branch below so the failure still surfaces.
    if (isCardResult(ev) && !ev.isError) {
      i++;
      continue;
    }
    if (ev.author === 'user' || ev.kind === 'text') {
      if (ev.author === 'user' && !isSteeredPrompt(ev)) compacting = undefined;
      items.push({ type: 'message', key: ev.id, event: ev });
      i++;
      continue;
    }
    if (ev.kind === 'thinking') {
      const next = eventAfter(events, i);
      const end = ev.endTs ?? next?.ts;
      items.push({
        type: 'thinking',
        key: ev.id,
        event: ev,
        durationMs: end != null ? Math.max(0, end - ev.ts) : undefined,
      });
      i++;
      continue;
    }
    if (ev.kind === 'compaction' || ev.kind === 'status') {
      const item: FeedItem = { type: 'status', key: ev.id, event: ev };
      // A finished compaction retires its own "Compacting…" line, which would
      // otherwise linger above the divider as if still running.
      if (isCompactionDivider(ev) && compacting) {
        retired.add(compacting);
        compacting = undefined;
      } else if (isCompactingStatus(ev.text)) {
        compacting = item;
      }
      items.push(item);
      i++;
      continue;
    }
    // A pure error event (no tool call) and a failed child session/plan result surface
    // as a standalone error. An ordinary failed tool result is not diverted here;
    // it flows into its tool group below and folds into the tool card as an error.
    if (ev.kind === 'error' || (ev.isError && isCardResult(ev))) {
      // A harness retrying its connection reports every attempt; one row that
      // keeps the latest state reads the same and leaves the work visible.
      const last = items.at(-1);
      if (last?.type === 'error' && isReconnectNotice(last.event) && isReconnectNotice(ev)) {
        items[items.length - 1] = { ...last, event: ev, attempts: (last.attempts ?? 1) + 1 };
      } else {
        items.push({ type: 'error', key: ev.id, event: ev });
      }
      i++;
      continue;
    }
    if (ev.kind === 'tool_call') {
      const change = extractFileChange(ev.toolName, ev.toolArgs);
      if (change) {
        // Fold a contiguous run of file edits into one collapsible group so a
        // large multi-file change doesn't bury the chat under dozens of cards.
        const changes: FeedChange[] = [];
        // Dedupe by toolUseId: a single edit can arrive as many streaming
        // tool_call snapshots; counting each one inflates the diff stats and
        // floods the group with repeated rows. Keep only the latest per call.
        const byToolUse = new Map<string, number>();
        const addChange = (e: TranscriptEvent, c: FileChange) => {
          const entry: FeedChange = { event: e, change: c };
          if (e.toolUseId && !answeredToolUseIds.has(e.toolUseId)) entry.pending = true;
          const at = e.toolUseId ? byToolUse.get(e.toolUseId) : undefined;
          if (at != null) changes[at] = entry;
          else {
            if (e.toolUseId) byToolUse.set(e.toolUseId, changes.length);
            changes.push(entry);
          }
        };
        addChange(ev, change);
        i++;
        while (i < events.length) {
          const t = events[i];
          // Real transcripts interleave each edit's tool_result between calls;
          // fold a successful edit result into the run so consecutive edits group
          // into one card. A failed result breaks out so it can surface.
          if (t.kind === 'tool_result') {
            if (t.isError || artifacts.cards.has(t)) break;
            i++;
            continue;
          }
          if (t.kind !== 'tool_call') break;
          const c = extractFileChange(t.toolName, t.toolArgs);
          if (!c) break;
          addChange(t, c);
          i++;
        }
        if (changes.length === 1)
          items.push({ type: 'diff', key: changes[0].event.id, ...changes[0] });
        else items.push({ type: 'diffs', key: `diffs-${ev.id}`, changes });
        continue;
      }
      // Polling or stopping an existing subagent is bookkeeping the wave card
      // already speaks for, so it never becomes a row of its own.
      if (isSubagentPoll(ev)) {
        i++;
        if (isResultFor(ev, events[i])) i++;
        continue;
      }
      if (isImageGenerationTool(ev.toolName)) {
        // A failed result is claimed too: isResultFor keeps failures visible for
        // ordinary tools, but here the card is what shows the failure.
        const result = ev.toolUseId ? imageResults.get(ev.toolUseId) : undefined;
        if (result) claimed.add(result);
        items.push({
          type: 'generated_image',
          key: ev.id,
          event: ev,
          ...(result ? { result } : {}),
        });
        i++;
        continue;
      }
      if (childSessionCards && isChildSessionTool(ev.toolName, ev.toolArgs)) {
        const key = ev.toolUseId ?? ev.id;
        const at = childSessionIndex.get(key);
        if (at == null) {
          if (groupChildSessions) {
            // Merge into the trailing wave item so a turn's spawns stay one
            // card at the spot where the spawning happened.
            const prevIdx = items.length - 1;
            const prev: FeedItem | undefined = items.length > 0 ? items[prevIdx] : undefined;
            if (prev?.type === 'child_sessions') {
              childSessionIndex.set(key, prevIdx);
              items[prevIdx] = { ...prev, events: [...prev.events, ev] };
            } else {
              childSessionIndex.set(key, items.length);
              items.push({ type: 'child_sessions', key: `child-sessions-${key}`, events: [ev] });
            }
          } else {
            childSessionIndex.set(key, items.length);
            items.push({ type: 'child_session', key: `child-session-${key}`, event: ev });
          }
        } else {
          const cur = items[at];
          if (cur.type === 'child_sessions') {
            items[at] = {
              ...cur,
              events: cur.events.map((e) =>
                (e.toolUseId ?? e.id) === key ? mergeChildSessionSpawn(e, ev) : e,
              ),
            };
          } else if (cur.type === 'child_session') {
            items[at] = { ...cur, event: mergeChildSessionSpawn(cur.event, ev) };
          }
        }
        i++;
        // Advance past an adjacent successful completion result (the common live
        // case); a result batched elsewhere is dropped by the group-wide guards.
        // Correlate by toolUseId since history results carry no toolName.
        if (isResultFor(ev, events[i])) i++;
        continue;
      }
    }
    const group: TranscriptEvent[] = [];
    while (i < events.length) {
      const t = events[i];
      if (t.kind === 'tool_result') {
        // A failed child session/plan result breaks the group so the outer loop
        // surfaces it as a standalone error (its card/checklist can't convey
        // the failure). An ordinary failed result stays so it folds into its
        // tool card.
        if (t.isError && isCardResult(t)) break;
        // A successful child session/plan result is dropped (represented by its
        // card or checklist, or pure noise); other results stay in the group.
        if (!t.isError && isCardResult(t)) {
          i++;
          continue;
        }
        // A result already reclaimed inline by an earlier group (its call was
        // split from it by a child session spawn) must not be re-emitted here as
        // raw activity, which would duplicate the output.
        if (claimed.has(t)) {
          i++;
          continue;
        }
        // A successful result is owned by its call's group. A file edit has no
        // tools group; the diff state already represents that success. Neither
        // case may become raw output in an unrelated group.
        const owner = callOfResult.get(t);
        if (owner && !group.includes(owner)) {
          i++;
          continue;
        }
        group.push(t);
        i++;
        continue;
      }
      // Like a spawn, an image or a Canvas artifact is content with its own card.
      if ((t.kind === 'tool_call' && isImageGenerationTool(t.toolName)) || artifacts.cards.has(t))
        break;
      // A child session spawn must break the group so the outer loop can render it
      // as its own card instead of folding it into the generic tools group.
      if (childSessionCards && t.kind === 'tool_call' && isChildSessionTool(t.toolName, t.toolArgs))
        break;
      // Skipped rather than breaking the group, so a poll landing between two
      // real tool calls does not split them into two cards.
      if (isSubagentPoll(t)) {
        i++;
        continue;
      }
      if (t.kind === 'tool_call' && !extractFileChange(t.toolName, t.toolArgs)) {
        group.push(t);
        i++;
        continue;
      }
      break;
    }
    if (group.length) {
      // Reclaim any successful result whose call is in this group but was
      // separated from it (a child session spawn broke the group before the result
      // was reached) so it renders inline with its call rather than as a
      // detached raw result later. Card/plan results are intentionally left
      // out (handled by their card/checklist or dropped as noise).
      for (const c of group) {
        const r = resultOfCall.get(c);
        if (r && !group.includes(r) && !claimed.has(r) && !isCardResult(r)) {
          group.push(r);
          claimed.add(r);
        }
      }
      items.push({ type: 'tools', key: group[0].id, events: dedupePlanUpdates(group) });
      // The turn's Browser card appears where the turn first used the browser.
      for (const call of group) {
        const turn = browserTurns.get(call);
        if (turn) items.push({ type: 'browser', key: `browser-${call.id}`, ...turn });
      }
    } else i++;
    continue;
  }
  return retired.size ? items.filter((item) => !retired.has(item)) : items;
}

// Repeated TodoWrite calls in one activity group are noise (#20): keep only the
// latest plan snapshot and drop the superseded ones (and their empty results).
function dedupePlanUpdates(events: TranscriptEvent[]): TranscriptEvent[] {
  const plans = events.filter((e) => e.kind === 'tool_call' && classifyEvent(e) === 'plan_update');
  if (plans.length <= 1) return events;
  // A partial tool_call_delta normalizes as a plan_update carrying the tool name
  // but no `todos` payload; it must never become the kept snapshot or it would
  // replace the complete checklist with an empty "Updated plan". Prefer the
  // latest plan that has a real Todo payload (mirroring RightPanel), falling
  // back to the last plan only when none carry one.
  const withPayload = plans.filter((p) => hasTodoPayload(p.toolArgs));
  const keepId = (
    withPayload.length ? withPayload[withPayload.length - 1] : plans[plans.length - 1]
  ).id;
  // toolUseIds of superseded plan calls, so their own results are dropped no
  // matter where they sit in the group (replay batches calls before results).
  const supersededIds = new Set<string>();
  for (const plan of plans) {
    if (plan.id !== keepId && plan.toolUseId) supersededIds.add(plan.toolUseId);
  }
  const out: TranscriptEvent[] = [];
  for (let j = 0; j < events.length; j++) {
    const e = events[j];
    if (e.kind === 'tool_call' && classifyEvent(e) === 'plan_update' && e.id !== keepId) {
      // id-less live result sits right after its call; id-correlated results are
      // dropped by the supersededIds check below. Never drop a failed result.
      if (!e.toolUseId && isResultFor(e, events[j + 1])) j++;
      continue;
    }
    if (e.kind === 'tool_result' && !e.isError && e.toolUseId && supersededIds.has(e.toolUseId)) {
      continue;
    }
    out.push(e);
  }
  return out;
}
