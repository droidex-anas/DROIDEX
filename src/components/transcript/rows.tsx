import { lazy, useState, type ReactElement, type ReactNode } from 'react';
import type { TranscriptEvent } from '@droidex/protocol';
import {
  describeToolCall,
  droidexTool,
  routineKind,
  summarizeRoutine,
  toolMeta,
  safeJson,
  stripAnsi,
  formatDuration,
  parseTodos,
  isListingTool,
  isScriptTool,
  isWebSearchTool,
  isWebFetchTool,
  shellCommandOf,
} from '../../lib/tools';
import type { OpenReviewFileHandler } from '../../lib/reviewFocus';
import { classifyEvent } from '../../lib/transcript';
import { compactPath } from '../../lib/pathDisplay';
import { StreamingCaret } from '../StreamingCaret';
import {
  Caret,
  ChatSkeleton,
  ErrorTag,
  Expand,
  firstLine,
  linkify,
  useElapsed,
} from './primitives';
import { RowBody, RowEnd, RowToggle, ToolOutput, ToolPanel } from './row';
import { CommandCard, CommandLine } from './commandCard';
import { TranscriptImage } from '../media/TranscriptImage';
import { ToolLine } from './toolLine';
import { ToolFilesCard, type ExplorationCall } from './toolFilesCard';
import { SkillCard } from './skillCard';
import { LazyBoundary } from '../ui/LazyBoundary';
import { isQuestionTool, QuestionLine } from './questionLine';
import { WebFetchCard, WebSearchCard } from './webCards';

// A structured result whose call is out of view, as labelled fields.
const ResultFields = lazy(() =>
  import('./toolDetail').then((detail) => ({ default: detail.ResultFields })),
);

/* ── Thinking / Thought ── */
export function ThinkingItem({
  text,
  durationMs,
  active,
  startTs,
}: {
  text: string;
  durationMs?: number;
  active?: boolean;
  startTs?: number;
}) {
  const [open, setOpen] = useState(false);
  const elapsed = useElapsed(startTs, !!active);
  const label = active
    ? elapsed >= 1000
      ? `Thinking ${formatDuration(elapsed)}`
      : 'Thinking'
    : durationMs != null && durationMs >= 1000
      ? `Thought for ${formatDuration(durationMs)}`
      : 'Thought';
  return (
    <div>
      <RowToggle
        open={open}
        onToggle={() => {
          setOpen((o) => !o);
        }}
      >
        {active ? (
          <span className="shimmer-text text-body-strong tabular-nums">{label}</span>
        ) : (
          <span className="tabular-nums text-muted transition-colors group-hover:text-secondary">
            {label}
          </span>
        )}
        <Caret open={open} />
      </RowToggle>
      <RowBody open={open}>
        <div className="text-body text-quiet whitespace-pre-wrap break-words">
          {text}
          {active && <StreamingCaret />}
        </div>
      </RowBody>
    </div>
  );
}

/* ── Activity summaries ── */

interface ActivityCounts {
  editedPaths: Set<string>;
  // The one file read when exactly one was, so the fold can name it.
  readFile?: string;
  file: number;
  search: number;
  command: number;
  script: number;
  page: number;
  task: number;
  step: number;
  plan: number;
  onlyExec: boolean;
  onlyScript: boolean;
  onlyWeb: boolean;
  onlyPlan: boolean;
  sawCall: boolean;
}

function emptyCounts(): ActivityCounts {
  return {
    editedPaths: new Set(),
    file: 0,
    search: 0,
    command: 0,
    script: 0,
    page: 0,
    task: 0,
    step: 0,
    plan: 0,
    onlyExec: true,
    onlyScript: true,
    onlyWeb: true,
    onlyPlan: true,
    sawCall: false,
  };
}

function countToolCall(counts: ActivityCounts, e: TranscriptEvent): void {
  counts.sawCall = true;
  // A TodoWrite is internal plan bookkeeping, not a file/command, so it must
  // not inflate the "Explored N files" summary (#20).
  if (classifyEvent(e) === 'plan_update') {
    counts.plan++;
    counts.onlyExec = false;
    counts.onlyScript = false;
    counts.onlyWeb = false;
    return;
  }
  counts.onlyPlan = false;
  if (isScriptTool(e.toolName)) {
    counts.script++;
    counts.onlyExec = false;
    counts.onlyWeb = false;
    return;
  }
  counts.onlyScript = false;
  const { cat, detail } = toolMeta(e.toolName, e.toolArgs);
  if (cat !== 'exec') counts.onlyExec = false;
  if (cat !== 'web') counts.onlyWeb = false;
  if (cat === 'read') {
    counts.file++;
    // A lone read is named only when it read a file; a directory listing
    // (LS, list_directory) is still "1 file", never "Explored src".
    if (!isListingTool(e.toolName) && !detail.endsWith('/')) counts.readFile = detail;
  } else if (cat === 'search') counts.search++;
  else if (cat === 'exec') counts.command++;
  else if (cat === 'web') counts.page++;
  else if (cat === 'task') counts.task++;
  else if (cat === 'skill') counts.step++;
  else counts.step++;
}

function formatCounts(counts: ActivityCounts, live: boolean): string {
  const parts: string[] = [];
  const add = (n: number, s: string, p: string) => {
    if (n > 0) parts.push(`${String(n)} ${n === 1 ? s : p}`);
  };
  if (counts.file === 1 && counts.readFile) parts.push(compactPath(counts.readFile));
  else add(counts.file, 'file', 'files');
  add(counts.search, 'search', 'searches');
  add(counts.command, 'command', 'commands');
  add(counts.script, 'script', 'scripts');
  add(counts.page, 'page', 'pages');
  add(counts.task, 'task', 'tasks');
  add(counts.step, 'step', 'steps');
  add(counts.plan, 'plan update', 'plan updates');
  const verb =
    counts.onlyExec || counts.onlyScript
      ? live
        ? 'Running'
        : 'Ran'
      : counts.onlyWeb
        ? live
          ? 'Fetching'
          : 'Fetched'
        : live
          ? 'Exploring'
          : 'Explored';
  return `${verb} ${parts.join(', ')}`;
}

/* ── Condensed tool group: "Explored 4 files, 1 search" ── */
// True while a call in the group still awaits its result during a live
// session: the group's work is genuinely in flight, whether or not it is the
// feed's tail.
export function hasPendingCall(events: TranscriptEvent[], sessionLive: boolean): boolean {
  if (!sessionLive) return false;
  const { resultByCall } = correlateResults(events);
  // A plan update's result is consumed by its checklist rather than mapped to
  // the call, so it is looked up by id; one without an id cannot be paired
  // and counts as settled rather than pending forever.
  const resultIds = new Set(
    events.flatMap((e) => (e.kind === 'tool_result' && e.toolUseId ? [e.toolUseId] : [])),
  );
  return events.some((e) => {
    if (e.kind !== 'tool_call') return false;
    if (classifyEvent(e) === 'plan_update')
      return Boolean(e.toolUseId) && !resultIds.has(e.toolUseId ?? '');
    return !resultByCall.has(e);
  });
}

// `live` while the group's work is in flight: the summary then speaks in the
// same progressive voice as the rows it folds ("Running 2 commands").
export function summarizeTools(events: TranscriptEvent[], live = false): string {
  const counts = emptyCounts();
  for (const e of events) {
    if (e.kind === 'tool_call') countToolCall(counts, e);
  }
  if (!counts.sawCall) return 'Tool result';
  if (counts.onlyPlan) return live ? 'Updating plan' : 'Updated plan';
  return formatCounts(counts, live);
}

// A standalone failed result (or a pure error event) rendered as a collapsible
// row: a red "error" tag with the first line, expanding to the full message.
// An error reads like the other turn rows ("Worked for 12s"): a disclosure
// whose label names the error, with the tag at the row's right edge.
export function ErrorLine({ text, attempts }: { text: string; attempts?: number }) {
  const [open, setOpen] = useState(false);
  const body = stripAnsi(text).trim();
  const head = firstLine(body);
  const label = /^error\b/i.test(head) ? head : `Error: ${head}`;
  return (
    <div>
      <RowToggle
        open={open}
        onToggle={() => {
          setOpen((o) => !o);
        }}
      >
        <span className="min-w-0 truncate text-secondary">{label}</span>
        {attempts ? <span className="shrink-0 text-muted">· {attempts} attempts</span> : null}
        <Caret open={open} />
        <RowEnd>
          <ErrorTag />
        </RowEnd>
      </RowToggle>
      <RowBody open={open}>
        <ToolPanel tone="danger">
          <ToolOutput tone="danger">{linkify(body)}</ToolOutput>
        </ToolPanel>
      </RowBody>
    </div>
  );
}

// The steps card at the transcript's tail shows the plan itself, so a plan
// update in the transcript is one quiet line saying how far it got.
function TodoChecklist({ event }: { event: TranscriptEvent }) {
  const todos = parseTodos(event.toolArgs);
  const done = todos.filter((todo) => todo.status === 'completed').length;
  return (
    <div className="text-body text-secondary">
      Updated plan
      {todos.length > 0 ? (
        <span className="text-muted">
          {' '}
          · {done} of {todos.length} done
        </span>
      ) : null}
    </div>
  );
}

// Pair each tool_call with its tool_result across the whole group. Results
// correlate by toolUseId wherever they sit (replayed transcripts batch several
// calls before their results, so the result is often not adjacent); id-less
// live results fall back to the call they immediately follow. Returns the
// inline output for non-plan calls plus the set of results already accounted
// for, so the renderer never shows a correlated result a second time as raw
// activity. A plan_update's own *successful* result is consumed silently (the
// checklist conveys it); a failed one is left to surface.
export function correlateResults(events: TranscriptEvent[]): {
  resultByCall: Map<TranscriptEvent, TranscriptEvent>;
  consumed: Set<TranscriptEvent>;
} {
  const resultByCall = new Map<TranscriptEvent, TranscriptEvent>();
  const consumed = new Set<TranscriptEvent>();
  const resultById = new Map<string, TranscriptEvent>();
  for (const e of events)
    if (e.kind === 'tool_result' && e.toolUseId) resultById.set(e.toolUseId, e);
  let unmatchedIdlessCalls = 0;
  for (let i = 0; i < events.length; i++) {
    const call = events[i];
    if (call.kind === 'tool_result' && !call.toolUseId) {
      unmatchedIdlessCalls = Math.max(0, unmatchedIdlessCalls - 1);
    }
    if (call.kind !== 'tool_call') continue;
    let result: TranscriptEvent | undefined;
    if (call.toolUseId) {
      result = resultById.get(call.toolUseId);
    } else {
      unmatchedIdlessCalls++;
      const next = events.at(i + 1);
      // Multiple outstanding calls cannot be correlated safely without IDs.
      if (unmatchedIdlessCalls === 1 && next?.kind === 'tool_result' && !next.toolUseId) {
        result = next;
      }
    }
    if (!result || consumed.has(result)) continue;
    // A failed plan result must surface (the checklist cannot convey a failure),
    // so it is left unconsumed. Every other result — success or failure —
    // attaches to its call so a failure folds into the tool card as an "error".
    if (result.isError && classifyEvent(call) === 'plan_update') continue;
    if (classifyEvent(call) !== 'plan_update') resultByCall.set(call, result);
    consumed.add(result);
  }
  return { resultByCall, consumed };
}

// The maximal run of consecutive read/search calls starting at `start`, in
// which every member renders as file chips. Correlated results interleave with
// the calls (a replayed transcript batches several calls before their
// results), so consumed results are stepped over; anything else — another
// tool, a plan update, an unconsumed result — ends the run.
function gatherExplorationRun(
  events: TranscriptEvent[],
  start: number,
  resultByCall: Map<TranscriptEvent, TranscriptEvent>,
  consumed: Set<TranscriptEvent>,
  recovered: Set<TranscriptEvent>,
): { run: ExplorationCall[]; end: number } {
  const run: ExplorationCall[] = [
    { event: events[start], result: resultByCall.get(events[start]) },
  ];
  let end = start + 1;
  while (end < events.length) {
    const next = events[end];
    if ((next.kind === 'tool_result' && consumed.has(next)) || recovered.has(next)) {
      end++;
      continue;
    }
    if (next.kind !== 'tool_call' || classifyEvent(next) === 'plan_update') break;
    const { cat } = toolMeta(next.toolName, next.toolArgs);
    if (cat !== 'read' && cat !== 'search') break;
    run.push({ event: next, result: resultByCall.get(next) });
    end++;
  }
  return { run, end };
}

// Keys in any order serialize the same, so equal inputs give equal text.
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return value === undefined ? 'null' : JSON.stringify(value);
}

// Two calls retry each other only when they are the same tool, by family and
// name, given exactly the same input: turning a watch off is never a retry of
// turning it on, and reading one worker's handoff never stands in for another's.
function actionKey(call: TranscriptEvent): string {
  const droidex = droidexTool(call.toolName);
  const tool = droidex ? `${droidex.family}:${droidex.tool}` : (call.toolName ?? '');
  return `${tool} ${canonicalJson(call.toolArgs ?? null)}`;
}

// A failed call that the next call retried, after seeing the failure, and got
// through is not the outcome, so the retry's row speaks for both; while the
// retry is still in flight the failure is not final either. Only a failure
// nothing recovered from stays on screen.
function recoveredFailures(
  events: TranscriptEvent[],
  resultByCall: Map<TranscriptEvent, TranscriptEvent>,
  live: boolean,
): Set<TranscriptEvent> {
  const order = new Map(events.map((e, index) => [e, index]));
  const calls = events.filter((e) => e.kind === 'tool_call' && classifyEvent(e) !== 'plan_update');
  const recovered = new Set<TranscriptEvent>();
  for (let i = calls.length - 2; i >= 0; i--) {
    const failure = resultByCall.get(calls[i]);
    if (!failure?.isError || actionKey(calls[i]) !== actionKey(calls[i + 1])) continue;
    // A call sent beside the failure, before it answered, is not a retry.
    if ((order.get(failure) ?? Infinity) > (order.get(calls[i + 1]) ?? -1)) continue;
    const retry = resultByCall.get(calls[i + 1]);
    const retryHeld = retry
      ? (!retry.isError && !retry.interrupted) || recovered.has(calls[i + 1])
      : live;
    if (retryHeld) recovered.add(calls[i]);
  }
  return recovered;
}

// More settled steps than this in a row fold behind one line.
const RUN_ROWS_SHOWN = 3;

interface RunStep {
  call: TranscriptEvent;
  output?: string;
}

interface ToolRow {
  key: string;
  node: ReactNode;
  // Set on a call's one-line row; runs of them fold together. Only a call that
  // got through can hide behind the fold: a running, failed or interrupted one
  // stays in view, still inside its run so settling never remounts it.
  step?: RunStep & { foldable: boolean };
}

// Lookups count by kind; repeats of one action name what they acted on;
// anything else is counted as steps.
function summarizeRun(steps: RunStep[]): string {
  const kinds = steps.flatMap(({ call }) => routineKind(call.toolName, call.toolArgs) ?? []);
  if (kinds.length === steps.length) return summarizeRoutine(kinds);
  const labels = steps.map(({ call, output }) =>
    describeToolCall(call.toolName, call.toolArgs, { output }),
  );
  const { verb } = labels[0];
  const count = String(steps.length);
  if (labels.some((label) => label.verb !== verb)) return `Took ${count} steps`;
  if (labels[0].objectKind === 'command') return `${verb} ${count} commands`;
  const objects = [
    ...new Set(
      labels.flatMap((label) =>
        label.object
          ? [label.objectKind === 'path' ? compactPath(label.object) : label.object]
          : [],
      ),
    ),
  ];
  return objects.length > 1
    ? `${verb} ${objects.join(', ')}`
    : [verb, ...objects, `${count} times`].join(' ');
}

// Every run of call rows renders through here, folded or not, and each row
// keeps its place in the tree: a call settling, or the run folding, never
// remounts a row. Folding hides only calls that got through.
// Using a row (opening it, focusing a control in it) keeps the run open, so
// nothing folds away from under the reader.
function StepRun({ rows }: { rows: ToolRow[] }) {
  const [open, setOpen] = useState(false);
  const steps = rows.flatMap((row) => (row.step?.foldable ? [row.step] : []));
  const folds = steps.length > RUN_ROWS_SHOWN;
  const summary = folds ? summarizeRun(steps) : '';
  const keepOpen = () => {
    setOpen(true);
  };
  return (
    <div className="tool-run">
      {folds && (
        <RowToggle
          open={open}
          onToggle={() => {
            setOpen((o) => !o);
          }}
        >
          <span
            title={summary}
            className="min-w-0 truncate text-muted transition-colors group-hover:text-secondary"
          >
            {summary}
          </span>
          <Caret open={open} />
        </RowToggle>
      )}
      <div onClickCapture={keepOpen} onFocusCapture={keepOpen} className={folds ? 'pl-5' : ''}>
        {rows.map((row, index) => (
          <Expand key={row.key} open={open || !folds || row.step?.foldable !== true}>
            <div className={`tool-run-row ${index > 0 ? 'pt-2.5' : folds ? 'pt-1.5' : ''}`}>
              {row.node}
            </div>
          </Expand>
        ))}
      </div>
    </div>
  );
}

// Runs are keyed by their order in the group: a failed retry that brings its
// earlier attempt back at a run's head must not remount the rest of the run.
function foldStepRuns(rows: ToolRow[]): ReactNode[] {
  const nodes: ReactNode[] = [];
  let runs = 0;
  let i = 0;
  while (i < rows.length) {
    let end = i;
    while (end < rows.length && rows[end].step) end++;
    if (end === i) {
      nodes.push(rows[i].node);
      i++;
      continue;
    }
    const run = rows.slice(i, end);
    nodes.push(<StepRun key={`run-${String(runs)}`} rows={run} />);
    runs++;
    i = end;
  }
  return nodes;
}
// Render one tool group's calls as readable rows. `detailed` shows bodies
// inline (the detailed density); otherwise rows are lines that expand to their
// bodies on click, and more than three settled call rows in a row fold into
// one line.
// Reads and searches render visual-only rows (file chips, no raw body), and a
// consecutive burst of them merges into a single row.
export function renderToolEvents(
  events: TranscriptEvent[],
  live = false,
  detailed = false,
  onOpenReviewFile?: OpenReviewFileHandler,
): ReactNode[] {
  const rows: ToolRow[] = [];
  const pushRow = (node: ReactElement, step?: ToolRow['step']) => {
    rows.push({ key: node.key ?? String(rows.length), node, step });
  };
  const { resultByCall, consumed } = correlateResults(events);
  const recovered = recoveredFailures(events, resultByCall, live);
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.kind === 'tool_call') {
      if (recovered.has(e)) continue;
      if (classifyEvent(e) === 'plan_update') {
        pushRow(<TodoChecklist key={e.id} event={e} />);
        continue;
      }
      const result = resultByCall.get(e);
      // The provider says when a call never ran because the user steered or
      // stopped the turn. That is not a failure, and must not read as one.
      const interrupted = result?.interrupted === true;
      const isError = !!result?.isError;
      // A call without its result while the group is live is still in flight —
      // web/fetch cards show a shimmer until the result lands.
      const running = live && !result;
      // Call rows join a run that folds once enough of them got through.
      const step = detailed
        ? undefined
        : { call: e, output: result?.text, foldable: Boolean(result) && !isError && !interrupted };
      const { cat, detail } = toolMeta(e.toolName, e.toolArgs);
      // WebSearch's name matches the generic /search/ category, so route it by
      // name (not cat) to the readable result-card renderer.
      if (isQuestionTool(e.toolName)) {
        pushRow(
          <QuestionLine
            key={e.id}
            event={e}
            output={result?.text}
            error={isError}
            interrupted={interrupted}
            running={running}
          />,
        );
      } else if (isWebSearchTool(e.toolName)) {
        pushRow(
          <WebSearchCard
            key={e.id}
            event={e}
            output={result?.text}
            images={result?.images}
            error={isError}
            interrupted={interrupted}
            running={running}
            forceOpen={detailed}
          />,
        );
      } else if (isWebFetchTool(e.toolName) || cat === 'web') {
        // FetchUrl / page fetches get the same source-card treatment as search.
        pushRow(
          <WebFetchCard
            key={e.id}
            event={e}
            output={result?.text}
            images={result?.images}
            error={isError}
            interrupted={interrupted}
            running={running}
            forceOpen={detailed}
          />,
        );
      } else if (cat === 'skill') {
        // A skill invocation reads as the skill, not as its raw payload.
        pushRow(
          <SkillCard
            key={e.id}
            event={e}
            output={result?.text}
            images={result?.images}
            error={isError}
            interrupted={interrupted}
            running={running}
            forceOpen={detailed}
          />,
        );
      } else if (cat === 'exec') {
        const command = shellCommandOf(e.toolArgs) ?? detail;
        // Detailed density shows the terminal body inline; other densities keep
        // a one-line row that expands to it (a live call shimmers until done).
        pushRow(
          detailed ? (
            <CommandCard
              key={e.id}
              command={command}
              output={result?.text ?? e.text}
              images={result?.images}
              error={isError}
              interrupted={interrupted}
              running={running}
            />
          ) : (
            <CommandLine
              key={e.id}
              command={command}
              output={result?.text ?? e.text}
              images={result?.images}
              error={isError}
              interrupted={interrupted}
              running={running}
              forceOpen={false}
            />
          ),
          step,
        );
      } else if (cat === 'search' || cat === 'read') {
        // A burst of consecutive reads/searches is one exploration gesture and
        // renders as a single row with every file pooled into one chip rail.
        // Keyed by the run's first call, so a live row growing into a burst
        // keeps its chips instead of remounting.
        const { run, end } = gatherExplorationRun(events, i, resultByCall, consumed, recovered);
        pushRow(
          <ToolFilesCard key={e.id} calls={run} live={live} onOpenReviewFile={onOpenReviewFile} />,
        );
        // The run's results are consumed, so the tail skip renders nothing for
        // them; landing the loop past them keeps the walk linear.
        i = end - 1;
      } else {
        pushRow(
          <ToolLine
            key={e.id}
            event={e}
            output={result?.text}
            images={result?.images}
            error={isError}
            interrupted={interrupted}
            running={running}
            forceOpen={detailed}
            onOpenReviewFile={onOpenReviewFile}
          />,
          step,
        );
      }
      continue;
    }
    // A result already shown as its call's inline output (or a silently consumed
    // plan result) must not also render as raw activity.
    if (e.kind === 'tool_result' && consumed.has(e)) continue;
    // A result whose call is out of view still shows the pictures it carried.
    for (const [index, image] of (e.images ?? []).entries())
      pushRow(<TranscriptImage key={`${e.id}-${String(index)}-${image}`} reference={image} />);
    const body = stripAnsi(e.text ?? safeJson(e.toolArgs)).trimEnd();
    if (!body) continue;
    // A failed result with no call to fold into (e.g. a failed edit that broke
    // its diff run) renders as a compact, expandable error rather than a dump.
    if (e.kind === 'tool_result' && e.isError) {
      pushRow(<ErrorLine key={e.id} text={body} />);
      continue;
    }
    const plain = (
      <ToolPanel key={e.id} tone="recessed">
        <ToolOutput tone="faint">{linkify(body)}</ToolOutput>
      </ToolPanel>
    );
    // Only text that looks like JSON waits on the detail chunk; plain text, and
    // a log line like "[INFO] ready", shows at once.
    pushRow(
      /^\s*(?:\{\s*["}]|\[\s*(?:[[{"\d\]-]|true|false|null)|")/.test(body) ? (
        <LazyBoundary key={e.id} loading={<ChatSkeleton />} error={plain}>
          <ResultFields output={body} />
        </LazyBoundary>
      ) : (
        plain
      ),
    );
  }
  return foldStepRuns(rows);
}
