import {
  Activity,
  FileSearch,
  Globe,
  Plan,
  SquareTerminal,
  type IconComponent,
} from '@droidex/icons';
import { isImagePath } from '../../lib/localImage';
import { lazy, useContext, useState, type ReactElement, type ReactNode } from 'react';
import type { TranscriptEvent } from '@droidex/protocol';
import {
  describeToolCall,
  type ProjectToolLabel,
  droidexTool,
  routineKind,
  summarizeRoutine,
  toolMeta,
  safeJson,
  stripAnsi,
  formatDuration,
  parseTodos,
  isListingTool,
  isFileExploration,
  isScriptTool,
  isWebSearchTool,
  isWebFetchTool,
  shellCommandOf,
  isQuestionTool,
} from '../../lib/tools';
import { computerUseApp } from '../../lib/computerUseTool';
import type { OpenReviewFileHandler } from '../../lib/reviewFocus';
import { classifyEvent, needsItsCall } from '../../lib/transcript';
import { compactPath } from '../../lib/pathDisplay';
import { StreamingCaret } from '../StreamingCaret';
import { Caret, ChatSkeleton, Expand, linkify, useElapsed } from './primitives';
import { FailedRow, RowBody, RowToggle, ToolOutput, ToolPanel, ToolScroll } from './row';
import { CommandCard, CommandLine } from './commandCard';
import { ImageFold, keepsPicturesInRow, RunImages, toolEventImages } from './toolImages';
import { ProjectTranscript } from './projectTranscript';
import { ToolLine } from './toolLine';
import { imageRead, ToolFilesCard, type ExplorationCall } from './toolFilesCard';
import { SkillCard } from './skillCard';
import { LazyBoundary } from '../ui/LazyBoundary';
import { QuestionLine } from './questionLine';
import { WebFetchCard, WebSearchCard } from './webCards';
import { ScriptLine, splitScriptSteps } from './scriptCard';
import { toolCallIndexKey } from '../../lib/transcriptIngestion';

// A structured result that no call row holds, as labelled fields.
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
  const project = useContext(ProjectTranscript);
  const timed = durationMs != null && durationMs >= 1000;
  // In a Project chat, a thought with nothing to read and no time adds nothing.
  if (project && !active && !timed && !text.trim()) return null;
  const label = active
    ? elapsed >= 1000
      ? `Thinking ${formatDuration(elapsed)}`
      : 'Thinking'
    : timed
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
          <span key="active" className="shimmer-text text-body-strong tabular-nums">
            {label}
          </span>
        ) : (
          <span
            key="done"
            className="tabular-nums text-muted transition-colors group-hover:text-secondary"
          >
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
  imagePaths: Set<string>;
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
  calls: number;
  images: number;
}

function emptyCounts(): ActivityCounts {
  return {
    imagePaths: new Set(),
    file: 0,
    search: 0,
    command: 0,
    script: 0,
    page: 0,
    task: 0,
    step: 0,
    plan: 0,
    calls: 0,
    images: 0,
  };
}

function countToolCall(counts: ActivityCounts, e: TranscriptEvent): void {
  counts.calls++;
  // A TodoWrite is internal plan bookkeeping, not a file/command, so it must
  // not inflate the "Explored N files" summary (#20).
  if (classifyEvent(e) === 'plan_update') {
    counts.plan++;
    return;
  }
  if (isScriptTool(e.toolName)) {
    counts.script++;
    return;
  }
  const { cat, detail } = toolMeta(e.toolName, e.toolArgs);
  if (cat === 'read' && isFileExploration(e.toolName, e.toolArgs, cat)) {
    counts.file++;
    // A lone read is named only when it read a file; a directory listing
    // (LS, list_directory) is still "1 file", never "Explored src".
    if (!isListingTool(e.toolName) && !detail.endsWith('/')) {
      counts.readFile = detail;
      if (isImagePath(detail)) {
        counts.images++;
        counts.imagePaths.add(detail);
      }
    }
  } else if (cat === 'search' && isFileExploration(e.toolName, e.toolArgs, cat)) counts.search++;
  else if (cat === 'exec') counts.command++;
  else if (cat === 'web') counts.page++;
  else if (cat === 'task') counts.task++;
  else counts.step++;
}

function formatCounts(counts: ActivityCounts): string {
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
  return parts.join(', ');
}

/* ── Condensed tool group: "Explored 4 files, 1 search" ── */
// True while a call in the group still awaits its result during a live
// session: the group's work is genuinely in flight, whether or not it is the
// feed's tail.
export function hasPendingCall(events: TranscriptEvent[], sessionLive: boolean): boolean {
  if (!sessionLive) return false;
  const { resultByCall } = correlateResults(events);
  // A plan update settles at once: the feed drops its result, and its checklist
  // already shows where the plan stands.
  return events.some(
    (e) => e.kind === 'tool_call' && classifyEvent(e) !== 'plan_update' && !resultByCall.has(e),
  );
}

// `live` while the group's work is in flight: the summary then speaks in the
// same progressive voice as the rows it folds ("Running 2 commands").
export function summarizeTools(
  events: TranscriptEvent[],
  live = false,
): { label: string; icon: IconComponent } {
  const counts = emptyCounts();
  // A script's steps are part of the script, not calls of their own.
  events = splitScriptSteps(events).shown;
  for (const e of events) {
    if (e.kind === 'tool_call') countToolCall(counts, e);
  }
  if (!counts.calls) return { label: 'Tool result', icon: Activity };
  // A stopped read loses its result, so a settled read counts as seen only once answered.
  const results = events.filter((e) => e.kind === 'tool_result');
  const answered = new Set(results.map((e) => e.toolUseId));
  const allAnswered =
    results.length >= counts.calls &&
    events.every((e) => e.kind !== 'tool_call' || !e.toolUseId || answered.has(e.toolUseId));
  if (
    counts.images === counts.calls &&
    (live || allAnswered) &&
    !events.some((e) => e.isError === true || e.interrupted === true)
  ) {
    const { icon, target } = imageRead(counts.imagePaths.size);
    return { label: `${live ? 'Viewing' : 'Viewed'} ${target}`, icon };
  }
  if (counts.plan === counts.calls)
    return { label: live ? 'Updating plan' : 'Updated plan', icon: Plan };
  const target = formatCounts(counts);
  if (counts.command === counts.calls || counts.script === counts.calls)
    return { label: `${live ? 'Running' : 'Ran'} ${target}`, icon: SquareTerminal };
  if (counts.page === counts.calls)
    return { label: `${live ? 'Fetching' : 'Fetched'} ${target}`, icon: Globe };
  return { label: `${live ? 'Exploring' : 'Explored'} ${target}`, icon: FileSearch };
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
  const attach = (call: TranscriptEvent, result: TranscriptEvent) => {
    // A failed plan result must surface (the checklist cannot convey a failure),
    // so it is left unconsumed. Every other result — success or failure —
    // attaches to its call so a failure folds into the tool card as an "error".
    if (result.isError && classifyEvent(call) === 'plan_update') return;
    const previous = resultByCall.get(call);
    // Stop can take back an answer already on its question's row; the last word stands.
    if (previous && !isQuestionTool(call.toolName)) consumed.delete(previous);
    if (classifyEvent(call) !== 'plan_update') resultByCall.set(call, result);
    consumed.add(result);
  };
  // As the feed pairs them: a result answers the latest call with its id from
  // the same source, so a reused id never takes another call's output.
  const latestCall = new Map<string, TranscriptEvent>();
  let unmatchedIdlessCalls = 0;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    const key = e.toolUseId ? toolCallIndexKey(e.sourceSessionId, e.toolUseId) : undefined;
    if (e.kind === 'tool_result') {
      const call = key ? latestCall.get(key) : undefined;
      if (call) attach(call, e);
      if (!key) unmatchedIdlessCalls = Math.max(0, unmatchedIdlessCalls - 1);
      continue;
    }
    if (e.kind !== 'tool_call') continue;
    if (key) {
      latestCall.set(key, e);
      continue;
    }
    unmatchedIdlessCalls++;
    const next = events.at(i + 1);
    // Multiple outstanding calls cannot be correlated safely without IDs.
    if (unmatchedIdlessCalls === 1 && next?.kind === 'tool_result' && !next.toolUseId)
      attach(e, next);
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
    if (!isFileExploration(next.toolName, next.toolArgs, cat)) break;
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
  // The pictures the row's call produced, shown under it or, folded, under the run.
  images: string[];
  // Set on a call's one-line row; runs of them fold together. Only a call that
  // got through can hide behind the fold: a running, failed or interrupted one
  // stays in view, still inside its run so settling never remounts it.
  step?: RunStep & { foldable: boolean };
}

// Lookups count by kind; repeats of one action name what they acted on;
// anything else is counted as steps.
function summarizeRun(steps: RunStep[], labelProjectTool: ProjectToolLabel | undefined): string {
  const kinds = steps.flatMap(({ call }) => routineKind(call.toolName, call.toolArgs) ?? []);
  if (kinds.length === steps.length) return summarizeRoutine(kinds);
  const labels = steps.map(({ call, output }) =>
    describeToolCall(call.toolName, call.toolArgs, { output }, labelProjectTool),
  );
  const { verb } = labels[0];
  const count = String(steps.length);
  if (labels.some((label) => label.verb !== verb)) {
    const apps = new Set(steps.map(({ call }) => computerUseApp(call)));
    const [app] = apps;
    return app && apps.size === 1 ? `Took ${count} steps in ${app}` : `Took ${count} steps`;
  }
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
  const project = useContext(ProjectTranscript);
  const summary = folds ? summarizeRun(steps, project?.labelTool) : '';
  const folded = folds && !open;
  // A folding run keeps its folded rows' pictures under its header, open or closed.
  const runImages = folds
    ? [...new Set(rows.flatMap((row) => (row.step?.foldable ? row.images : [])))]
    : [];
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
      <RunImages images={runImages} className="pt-1.5" />
      <div onClickCapture={keepOpen} onFocusCapture={keepOpen} className={folds ? 'pl-5' : ''}>
        {rows.map((row, index) => {
          const shown = !folded || row.step?.foldable !== true;
          return (
            <ImageFold key={row.key} owns={folds && row.step?.foldable === true}>
              <Expand open={shown}>
                <div className={`tool-run-row ${index > 0 ? 'pt-2.5' : folds ? 'pt-1.5' : ''}`}>
                  {row.node}
                </div>
              </Expand>
            </ImageFold>
          );
        })}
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
  all: TranscriptEvent[],
  live = false,
  detailed = false,
  onOpenReviewFile?: OpenReviewFileHandler,
): ReactNode[] {
  const { shown: events, stepsOf } = splitScriptSteps(all);
  const rows: ToolRow[] = [];
  const pushRow = (node: ReactElement, images: string[] = [], step?: ToolRow['step']) => {
    rows.push({ key: node.key ?? String(rows.length), node, images, step });
  };
  // A call's pictures sit under its row, never inside the row's own disclosure.
  // Every call row has the same wrapper, so a result landing with a picture
  // never remounts the row (an open script stays open and keeps focus).
  const pushCallRow = (node: ReactElement, images: string[], step?: ToolRow['step']) => {
    pushRow(
      <div key={node.key ?? String(rows.length)}>
        {node}
        <RunImages images={images} className="mt-1.5" />
      </div>,
      images,
      step,
    );
  };
  const { resultByCall, consumed } = correlateResults(events);
  const recovered = recoveredFailures(events, resultByCall, live);
  const withResult = (call: TranscriptEvent) => {
    const result = resultByCall.get(call);
    return result ? [call, result] : [call];
  };
  const stepEvents = (script: TranscriptEvent) =>
    (stepsOf.get(script) ?? []).flatMap(({ call, result }) => (result ? [call, result] : [call]));
  // A call with its result and, for a script, the steps it ran, whose pictures are its own.
  const withSteps = (call: TranscriptEvent) => [...withResult(call), ...stepEvents(call)];
  // A failed attempt its retry recovered has no row; its pictures go with the retry.
  let retried: TranscriptEvent[] = [];
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.kind === 'tool_call') {
      if (recovered.has(e)) {
        retried.push(...withSteps(e));
        continue;
      }
      if (classifyEvent(e) === 'plan_update') {
        pushRow(<TodoChecklist key={e.id} event={e} />);
        continue;
      }
      const result = resultByCall.get(e);
      const images = toolEventImages([...retried, ...withSteps(e)]);
      const rowImages = keepsPicturesInRow(e) ? result?.images : undefined;
      const attempts = retried;
      retried = [];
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
      if (isScriptTool(e.toolName)) {
        pushCallRow(
          <ScriptLine
            key={e.id}
            event={e}
            steps={stepsOf.get(e) ?? []}
            output={result?.text}
            images={rowImages}
            error={isError}
            interrupted={interrupted}
            running={running}
            forceOpen={detailed}
          >
            {/* The script's row already shows its steps' pictures. */}
            <ImageFold>
              {renderToolEvents(stepEvents(e), running, false, onOpenReviewFile)}
            </ImageFold>
          </ScriptLine>,
          images,
          step,
        );
      } else if (isQuestionTool(e.toolName)) {
        pushCallRow(
          <QuestionLine
            key={e.id}
            event={e}
            output={result?.text}
            error={isError}
            interrupted={interrupted}
            running={running}
          />,
          images,
        );
      } else if (isWebSearchTool(e.toolName)) {
        pushCallRow(
          <WebSearchCard
            key={e.id}
            event={e}
            output={result?.text}
            error={isError}
            interrupted={interrupted}
            running={running}
            forceOpen={detailed}
          />,
          images,
        );
      } else if (isWebFetchTool(e.toolName) || cat === 'web') {
        // FetchUrl / page fetches get the same source-card treatment as search.
        pushCallRow(
          <WebFetchCard
            key={e.id}
            event={e}
            output={result?.text}
            error={isError}
            interrupted={interrupted}
            running={running}
            forceOpen={detailed}
          />,
          images,
        );
      } else if (cat === 'skill') {
        // A skill invocation reads as the skill, not as its raw payload.
        pushCallRow(
          <SkillCard
            key={e.id}
            event={e}
            output={result?.text}
            error={isError}
            interrupted={interrupted}
            running={running}
            forceOpen={detailed}
          />,
          images,
        );
      } else if (cat === 'exec') {
        const command = shellCommandOf(e.toolArgs) ?? detail;
        // Detailed density shows the terminal body inline; other densities keep
        // a one-line row that expands to it (a live call shimmers until done).
        pushCallRow(
          detailed ? (
            <RowBody key={e.id} open scroll under="flush">
              <CommandCard
                command={command}
                output={result?.text ?? e.text}
                images={rowImages}
                error={isError}
                interrupted={interrupted}
                running={running}
              />
            </RowBody>
          ) : (
            <CommandLine
              key={e.id}
              command={command}
              output={result?.text ?? e.text}
              images={rowImages}
              error={isError}
              interrupted={interrupted}
              running={running}
              forceOpen={false}
            />
          ),
          images,
          step,
        );
      } else if (isFileExploration(e.toolName, e.toolArgs, cat)) {
        // A burst of consecutive reads/searches is one exploration gesture and
        // renders as a single row with every file pooled into one chip rail.
        // Keyed by the run's first call, so a live row growing into a burst
        // keeps its chips instead of remounting.
        const { run, end } = gatherExplorationRun(events, i, resultByCall, consumed, recovered);
        pushCallRow(
          <ToolFilesCard key={e.id} calls={run} live={live} onOpenReviewFile={onOpenReviewFile} />,
          // Every call in the span is in the run or an attempt it recovered.
          toolEventImages([
            ...attempts,
            ...events.slice(i, end).flatMap((x) => (x.kind === 'tool_call' ? withResult(x) : [])),
          ]),
        );
        // The run's results are consumed, so the tail skip renders nothing for
        // them; landing the loop past them keeps the walk linear.
        i = end - 1;
      } else {
        pushCallRow(
          <ToolLine
            key={e.id}
            event={e}
            output={result?.text}
            images={rowImages}
            error={isError}
            interrupted={interrupted}
            running={running}
            forceOpen={detailed}
            onOpenReviewFile={onOpenReviewFile}
          />,
          images,
          step,
        );
      }
      continue;
    }
    // A result already shown as its call's inline output (or a silently consumed
    // plan result) must not also render as raw activity.
    if (e.kind === 'tool_result' && consumed.has(e)) continue;
    // An answer given turns later, whose question is out of view, still reads as one.
    if (isQuestionTool(e.toolName)) {
      pushRow(
        <QuestionLine
          key={e.id}
          event={e}
          output={e.text}
          error={e.isError}
          interrupted={e.interrupted}
        />,
      );
      continue;
    }
    // A result whose call is out of view still shows the pictures it carried.
    if (e.images?.length) pushRow(<RunImages key={`${e.id}-images`} images={e.images} />);
    if (needsItsCall(e)) continue;
    const body = stripAnsi(e.text ?? safeJson(e.toolArgs)).trimEnd();
    if (!body) continue;
    // A failed result with no call to fold into (e.g. a failed edit that broke
    // its diff run) renders as a compact, expandable error rather than a dump.
    const failed = e.kind === 'tool_result' && e.isError;
    const plain = failed ? (
      <FailedRow key={e.id} verb="Couldn't run a tool" message={body} />
    ) : (
      <ToolScroll key={e.id}>
        <ToolPanel tone="recessed">
          <ToolOutput tone="faint">{linkify(body)}</ToolOutput>
        </ToolPanel>
      </ToolScroll>
    );
    // Only text that looks like JSON waits on the detail chunk; plain text, and
    // a log line like "[INFO] ready", shows at once.
    pushRow(
      /^\s*(?:\{\s*["}]|\[\s*(?:[[{"\d\]-]|true|false|null)|")/.test(body) ? (
        <LazyBoundary key={e.id} loading={<ChatSkeleton />} error={plain}>
          <ResultFields output={body} isError={failed} />
        </LazyBoundary>
      ) : (
        plain
      ),
    );
  }
  return foldStepRuns(rows);
}
