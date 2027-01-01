import { useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { githubPrUrl, type TranscriptEvent } from '@droidex/protocol';
import {
  droidexTool,
  humanizeToolName,
  loadedToolsOf,
  type DroidexTool,
  type LoadedTool,
} from '../../lib/tools';
import { isComputerUseTool } from '../../lib/computerUseTool';
import { isSimulatorTool } from '../../lib/simulatorTool';
import { fileImageReference } from '../../lib/localImage';
import { pathFileName } from '../../lib/pathDisplay';
import { Markdown } from '../Markdown';
import { ImageStrip } from '../media/ImageStrip';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';
import { RemoteLinkIconsContext } from './LinkBadge';
import { Caret, httpHref, linkify, openLink } from './primitives';
import { ProjectTranscript } from './projectTranscript';
import { ProseFileLinks } from './ProseFileLink';
import { FailedRow, FailureMessage, ToolOutput, ToolPanel, ToolScroll } from './row';
import { ToolCallCard } from './commandCard';
import { ToolActionsContext } from './toolActions';
import { LIST_ITEMS_SHOWN, RecordList, RevealMore } from './toolLists';
import {
  fieldsOf,
  harnessName,
  isIdField,
  readableScalar,
  recordsOf,
  type Fields,
} from './toolValues';
import { UsageCard } from './usageCard';

/* What an expanded tool row shows: what the call was asked and what came of
   it, in words. DROIDEX's own tools each get a preview shaped like what they
   carry (a brief, a plan, a handoff); any other tool shows its arguments and
   its answer as labelled fields, never as raw JSON. Loaded on first expand. */

function listOf(value: unknown): Fields[] {
  return Array.isArray(value) ? value.map(fieldsOf) : [];
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function textsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap((item) => textOf(item) ?? []) : [];
}

function clockTime(value: unknown): string | undefined {
  const at = typeof value === 'string' ? new Date(value) : undefined;
  return at && !Number.isNaN(at.getTime())
    ? at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : undefined;
}

// What a call answered: a structured value, plain text, nothing, or whatever it
// had said when it was cut off, which says nothing about what it changed.
type Answer =
  | { kind: 'value'; value: object }
  | { kind: 'text'; text: string }
  | { kind: 'none' }
  | { kind: 'interrupted'; text: string };

// MCP servers can answer in content blocks; their text is the answer.
function contentText(value: unknown): string | undefined {
  const blocks = Array.isArray(value) ? value : fieldsOf(value).content;
  if (!Array.isArray(blocks) || blocks.length === 0) return undefined;
  const texts = blocks
    .map(fieldsOf)
    .flatMap((block) =>
      block.type === 'text' && typeof block.text === 'string' ? [block.text] : [],
    );
  return texts.length === blocks.length ? texts.join('\n\n') : undefined;
}

function readAnswer(output: string): Answer {
  const trimmed = output.trim();
  if (!trimmed) return { kind: 'none' };
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return { kind: 'text', text: trimmed };
  }
  // A JSON string or a block of text is words, which may themselves be JSON.
  const words = typeof value === 'string' ? value : contentText(value);
  if (words !== undefined)
    return words.trim() === trimmed ? { kind: 'text', text: trimmed } : readAnswer(words);
  return value && typeof value === 'object'
    ? { kind: 'value', value }
    : { kind: 'text', text: trimmed };
}

// A failure can send its details as JSON inside a string, at any depth; each
// reads as what it encodes.
function readableFailure(value: object): object {
  const read = (item: unknown): unknown => {
    if (typeof item !== 'string')
      return item && typeof item === 'object' ? readableFailure(item) : item;
    const answer = readAnswer(item);
    if (answer.kind === 'value') return readableFailure(answer.value);
    return answer.kind === 'text' ? answer.text : '';
  };
  if (Array.isArray(value)) {
    const items: unknown[] = value;
    return items.map(read);
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, read(item)]));
}

/* ── Labelled fields: any structured value, as words ── */

const FIELDS_SHOWN = 4;
const KEY_FIELDS = [
  'delivery',
  'status',
  'state',
  'title',
  'name',
  'query',
  'provider',
  'modelId',
  'harness',
  'model',
  'prompt',
  'error',
  'message',
  'text',
  'summary',
  'note',
  'content',
  'output',
  'result',
  'branch',
];
const NESTING_SHOWN = 2;

// A list or object holding only blanks says nothing either.
function isBlank(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return !value.trim();
  return typeof value === 'object' && Object.values(value).every(isBlank);
}

function scalarText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return undefined;
}

// A value shows in full: the region around the detail is the one place that
// previews and scrolls, so nothing inside it scrolls on its own.
function DetailValue({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('whitespace-pre-wrap break-words tabular-nums', className)}>{children}</div>
  );
}

// An opened record line shows the record as the fields any object shows.
function recordDetail(depth: number) {
  return function RecordFields(record: Fields) {
    return <FieldValue value={record} depth={depth} />;
  };
}

// `name` is the field the value sits in, which says how to read it: a time, a harness, a path.
function FieldValue({ value, depth, name = '' }: { value: unknown; depth: number; name?: string }) {
  const scalar = readableScalar(name, value);
  if (scalar !== undefined)
    return (
      <DetailValue>
        <span title={scalar.full}>{linkify(scalar.text)}</span>
      </DetailValue>
    );
  if (Array.isArray(value)) {
    const list: unknown[] = value;
    const items = list.filter((item) => !isBlank(item));
    const records = recordsOf(items);
    if (records) return <RecordList records={records} detail={recordDetail(depth)} />;
    const scalars = items.map(scalarText);
    if (scalars.every((item) => item !== undefined))
      return <FieldValue value={scalars.join(', ')} depth={depth} />;
    return <FieldItems items={items} depth={depth} />;
  }
  if (value && typeof value === 'object') {
    if (depth >= NESTING_SHOWN) return <NestedFields value={fieldsOf(value)} depth={depth} />;
    return <FieldList value={fieldsOf(value)} depth={depth + 1} />;
  }
  return null;
}

function FieldItems({ items, depth }: { items: unknown[]; depth: number }) {
  const [count, setCount] = useState(LIST_ITEMS_SHOWN);
  return (
    <div className="space-y-1">
      <ol className="space-y-2">
        {items.slice(0, count).map((item, index) => (
          <li key={String(index)}>
            <FieldValue value={item} depth={depth} />
          </li>
        ))}
      </ol>
      <RevealMore total={items.length} count={count} setCount={setCount} />
    </div>
  );
}

// Deep nesting folds behind a count that opens the fields below it.
function NestedFields({ value, depth }: { value: Fields; depth: number }) {
  const [open, setOpen] = useState(false);
  const count = Object.keys(value).length;
  return (
    <div className="space-y-1">
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={open}
        labelClassName="tabular-nums"
        onClick={() => {
          setOpen((o) => !o);
        }}
      >
        {count === 1 ? '1 field' : `${String(count)} fields`}
        <Caret open={open} />
      </Button>
      {open && <FieldList value={value} depth={depth + 1} />}
    </div>
  );
}

function FieldRow({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline gap-3">
      <dt className="w-28 shrink-0 truncate text-caption text-muted">{humanizeToolName(name)}</dt>
      <dd className="min-w-0 flex-1 text-secondary">{children}</dd>
    </div>
  );
}

function FieldList({ value, depth = 0 }: { value: Fields; depth?: number }) {
  // A plain `ok: true` only repeats that the call worked.
  const all = Object.entries(value).filter(
    ([key, item]) => !isBlank(item) && !(key === 'ok' && item === true),
  );
  // Lists of records read best across the whole panel, ahead of the fields.
  const lists = all.flatMap(([key, item]) => {
    const records = recordsOf(item);
    return records ? [{ key, records }] : [];
  });
  const entries = all.filter(([key]) => !lists.some((list) => list.key === key));
  // A fixed start, not the first payload's size: a streamed call gains fields.
  const [count, setCount] = useState(FIELDS_SHOWN);
  if (all.length === 0) return null;
  const ids = entries.filter(([key, item]) => isIdField(key, item));
  const named = entries.filter((entry) => !ids.includes(entry));
  const ordered = [
    ...KEY_FIELDS.flatMap((key) => named.filter(([name]) => name === key)),
    ...named.filter(([key]) => !KEY_FIELDS.includes(key)),
    ...ids,
  ];
  return (
    <div className="space-y-2">
      {lists.map(({ key, records }) =>
        lists.length === 1 ? (
          <RecordList key={key} records={records} detail={recordDetail(depth)} />
        ) : (
          <Section key={key} label={humanizeToolName(key)}>
            <RecordList records={records} detail={recordDetail(depth)} />
          </Section>
        ),
      )}
      {ordered.length > 0 && (
        <div className="space-y-1">
          <dl className="space-y-1">
            {ordered.slice(0, count).map(([key, item]) => (
              <FieldRow key={key} name={key}>
                <FieldValue value={item} depth={depth} name={key} />
              </FieldRow>
            ))}
          </dl>
          <RevealMore
            total={ordered.length}
            count={count}
            setCount={setCount}
            initialCount={FIELDS_SHOWN}
          />
        </div>
      )}
    </div>
  );
}

function AnswerView({ answer }: { answer: Answer }) {
  if (answer.kind === 'value') return <FieldValue value={answer.value} depth={0} />;
  if (answer.kind === 'none' || !answer.text) return null;
  return (
    <DetailValue className="font-mono text-code text-muted">{linkify(answer.text)}</DetailValue>
  );
}

/** What a call was asked that its row does not already say. */
function unsaidArgs(toolName: string | undefined, args: Fields): Fields {
  if (isComputerUseTool(toolName)) return { ...args, action: undefined, app: undefined };
  // A ref and how the call was made mean nothing to the reader.
  if (isSimulatorTool(toolName))
    return {
      ...args,
      action: undefined,
      ref: undefined,
      to_ref: undefined,
      then_read: undefined,
      wait: undefined,
    };
  return args;
}

function callPreview(args: Fields, answer: Answer): ReactNode {
  return (
    <>
      <FieldList value={args} />
      <AnswerView answer={answer} />
    </>
  );
}

// With no call to say what a result answered, every field it returned shows,
// an empty one as "None", a batch at a time.
function ResultEntries({ value }: { value: object }) {
  const [count, setCount] = useState(LIST_ITEMS_SHOWN);
  const entries: [string, unknown][] = Object.entries(value);
  if (entries.length === 0) return <Empty>Empty</Empty>;
  if (Array.isArray(value)) return <FieldValue value={entries.map(([, item]) => item)} depth={0} />;
  return (
    <div className="space-y-1">
      <dl className="space-y-1">
        {entries.slice(0, count).map(([key, item]) => (
          <FieldRow key={key} name={key}>
            {isBlank(item) ? <Empty>None</Empty> : <FieldValue value={item} depth={1} name={key} />}
          </FieldRow>
        ))}
      </dl>
      <RevealMore total={entries.length} count={count} setCount={setCount} />
    </div>
  );
}

const ERROR_KEYS = ['error', 'message', 'detail', 'reason', 'summary', 'title'];

// The words a structured failure leads with, looking into a nested error or a list.
function errorWords(value: unknown): string | undefined {
  if (typeof value === 'string') return textOf(value);
  if (!value || typeof value !== 'object') return undefined;
  const fields = fieldsOf(value);
  const items: unknown[] = Array.isArray(value) ? value : ERROR_KEYS.map((key) => fields[key]);
  for (const item of items) {
    const words = errorWords(item);
    if (words) return words;
  }
  return undefined;
}

// A failure that no call row holds, named by its words rather than its syntax.
function FailedResult({ answer }: { answer: Answer }) {
  if (answer.kind !== 'value')
    return (
      <FailedRow verb="Couldn't run a tool" message={answer.kind === 'text' ? answer.text : ''} />
    );
  const value = readableFailure(answer.value);
  return (
    <FailedRow verb="Couldn't run a tool" message={errorWords(value) ?? ''}>
      <ToolPanel className="text-body">
        <ResultEntries value={value} />
      </ToolPanel>
    </FailedRow>
  );
}

/** A result that no call row holds: its answer in words, never raw JSON. */
export function ResultFields({ output, isError = false }: { output: string; isError?: boolean }) {
  const answer = readAnswer(output);
  if (isError) return <FailedResult answer={answer} />;
  if (answer.kind !== 'value' && answer.kind !== 'text') return null;
  return (
    <ToolScroll>
      <ToolPanel tone="recessed" className="text-body">
        {answer.kind === 'value' ? (
          <ResultEntries value={answer.value} />
        ) : (
          <ToolOutput tone="faint">{linkify(answer.text)}</ToolOutput>
        )}
      </ToolPanel>
    </ToolScroll>
  );
}

/* ── Shared preview parts ── */

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="text-caption text-muted">{label}</p>
      {children}
    </div>
  );
}

// Tool text comes from models and files, not from the user: like a fetched
// page, it never loads remote images, runs app fences, or turns paths into
// controls, and a link in it never asks the host it names for an icon.
// Quiet prose is someone else's reply quoted inside a tool row: its headings
// read as bold lines of the same size, not as headings of this chat.
const QUIET_PROSE =
  'text-secondary [&_:is(h1,h2,h3,h4,h5,h6)]:mb-1 [&_:is(h1,h2,h3,h4,h5,h6)]:mt-3 [&_:is(h1,h2,h3,h4,h5,h6)]:text-prose [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold';

function Prose({ text, quiet = false }: { text: string; quiet?: boolean }) {
  return (
    <DetailValue className={cn('whitespace-normal text-prose', quiet && QUIET_PROSE)}>
      <RemoteLinkIconsContext.Provider value={false}>
        <ProseFileLinks>
          <Markdown allowGeneratedContent={false} allowImages={false}>
            {text}
          </Markdown>
        </ProseFileLinks>
      </RemoteLinkIconsContext.Provider>
    </DetailValue>
  );
}

// Labelled prose fields, in the order given, skipping the empty ones.
function ProseSections({ fields, labels }: { fields: Fields; labels: [string, string][] }) {
  return labels.map(([key, label]) => {
    const text = textOf(fields[key]);
    return text ? (
      <Section key={key} label={label}>
        <Prose text={text} />
      </Section>
    ) : null;
  });
}

function MetaLine({ parts, title }: { parts: (string | undefined)[]; title?: string }) {
  const shown = parts.filter(Boolean);
  return shown.length > 0 ? (
    <p title={title} className="text-caption text-muted">
      {shown.join(' · ')}
    </p>
  ) : null;
}

function ExternalLink({ url, children }: { url: string; children: ReactNode }) {
  const href = httpHref(url);
  if (!href) return <span>{children}</span>;
  return (
    <a
      href={href}
      onClick={(event) => {
        openLink(event, href);
      }}
      className="inline-link text-link"
    >
      {children}
    </a>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-muted">{children}</p>;
}

/* ── Project previews ── */

function HandoffPreview({ appSessionId, result }: { appSessionId: string; result: Fields }) {
  const { openHandoff } = useContext(ToolActionsContext);
  const content = textOf(result.content);
  const task = textOf(result.task);
  const path = textOf(result.path);
  if (!content) return null;
  const updated = clockTime(result.updated_at);
  return (
    <div className="space-y-2">
      <div className="flex min-w-0 items-center gap-2">
        <p className="min-w-0 truncate text-caption text-muted">
          {updated ? `Updated ${updated}` : 'Handoff'}
        </p>
        {result.stale === true && (
          <Badge tone="warning" title={textOf(result.stale_reason)}>
            May be out of date
          </Badge>
        )}
        {openHandoff && task && path && (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            onClick={() => {
              openHandoff({ appSessionId, task, path });
            }}
          >
            Open
          </Button>
        )}
      </div>
      <Prose text={content} />
    </div>
  );
}

function PlanPreview({ args, ids }: { args: Fields; ids: boolean }) {
  const tasks = listOf(args.tasks).sort(
    (a, b) => Number(a.order) - Number(b.order) || String(a.id).localeCompare(String(b.id)),
  );
  return (
    <div className="space-y-2">
      {textOf(args.reason) && <p className="text-secondary">{textOf(args.reason)}</p>}
      <ol className="space-y-1">
        {tasks.map((task, index) => {
          // Tasks that share an order run side by side, so the step shows once.
          const step =
            index === 0 || tasks[index - 1].order !== task.order ? scalarText(task.order) : '';
          return (
            <li key={String(task.id)} className="flex min-w-0 items-baseline gap-2.5">
              <span className="w-4 shrink-0 text-caption text-muted tabular-nums">{step}</span>
              {ids && <span className="shrink-0 text-muted tabular-nums">{textOf(task.id)}</span>}
              <span className="min-w-0 flex-1 truncate text-primary" title={textOf(task.done_when)}>
                {textOf(task.title)}
              </span>
              <span className="shrink-0 text-caption text-muted">
                {harnessName(task.harness) ?? textOf(task.harness)}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// A brief heads with who takes it: outside a Project its role, in one the task's name.
function BriefPreview({ args, who }: { args: Fields; who: string | undefined }) {
  const may = textsOf(args.may_touch);
  return (
    <div className="space-y-2">
      <MetaLine parts={[who, harnessName(args.harness), textOf(args.model)]} />
      {textOf(args.task_text) && <Prose text={textOf(args.task_text) ?? ''} />}
      <ProseSections
        fields={args}
        labels={[
          ['context', 'Context'],
          ['already_decided', 'Already decided'],
          ['your_words', 'Your words'],
        ]}
      />
      {may.length > 0 && (
        <Section label="May touch">
          <p className="break-words text-secondary">{may.join(', ')}</p>
        </Section>
      )}
    </div>
  );
}

const DECISIONS = new Map([
  ['allow', 'Allowed once'],
  ['deny', 'Denied'],
]);

function AnswerPreview({ args }: { args: Fields }) {
  const decision = typeof args.decision === 'string' ? DECISIONS.get(args.decision) : undefined;
  const option = textOf(args.option);
  return (
    <div className="space-y-2">
      {decision && <p className="text-secondary">{decision}</p>}
      {option && <p className="text-secondary">Chose {option}</p>}
      {textOf(args.text) && <Prose text={textOf(args.text) ?? ''} />}
    </div>
  );
}

const REPORT_FIELDS: [string, string][] = [
  ['summary', 'Summary'],
  ['check', 'Check'],
  ['changed', 'Changed'],
  ['decisions', 'Decisions'],
  ['tried_and_dropped', 'Tried and dropped'],
  ['left', 'Left to do'],
  ['gotchas', 'Gotchas'],
  ['question', 'Question'],
];

function ReportPreview({ args }: { args: Fields }) {
  const message = textOf(args.message);
  return (
    <div className="space-y-2">
      {message ? <Prose text={message} /> : <MetaLine parts={[textOf(args.status)]} />}
      <ProseSections fields={args} labels={REPORT_FIELDS} />
    </div>
  );
}

// The question as it was put to the user, with its choices.
function QuestionPreview({ args }: { args: Fields }) {
  const options = textsOf(args.options);
  return (
    <div className="space-y-2">
      <p className="text-body-strong text-primary">{textOf(args.question)}</p>
      {options.length > 0 && (
        <ol className="space-y-1">
          {options.map((option) => (
            <li key={option} className="break-words text-secondary">
              {option}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function GatePreview({ args }: { args: Fields }) {
  const command = textOf(args.command);
  return (
    <div className="space-y-2">
      {textOf(args.what) && <p className="text-primary">{textOf(args.what)}</p>}
      {command && (
        <pre className="whitespace-pre-wrap break-words font-mono text-code text-secondary">
          $ {command}
        </pre>
      )}
      {textOf(args.why) && <p className="text-secondary">{textOf(args.why)}</p>}
    </div>
  );
}

function RoutePreview({ result }: { result: Fields }) {
  const options = listOf(result.options);
  const skipped = listOf(result.skipped).flatMap((entry) => textOf(entry.reason) ?? []);
  return (
    <div className="space-y-2">
      {options.length > 0 ? (
        <ol className="space-y-1">
          {options.map((option, index) => (
            <li key={String(index)} className="flex min-w-0 items-baseline gap-2.5">
              <span className="w-4 shrink-0 text-caption text-muted tabular-nums">{index + 1}</span>
              <span className="w-24 shrink-0 truncate text-primary">
                {harnessName(option.harness) ?? textOf(option.harness)}
              </span>
              <span className="min-w-0 flex-1 truncate text-secondary">
                {textOf(option.reason)}
              </span>
              <span className="shrink-0 truncate text-caption text-muted">
                {[textOf(option.model), option.cost === 'unknown' ? undefined : textOf(option.cost)]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <Empty>No harness can take this task now.</Empty>
      )}
      {skipped.length > 0 && (
        <p className="text-caption text-muted">Skipped {skipped.join(', ')}</p>
      )}
    </div>
  );
}

function AgentsPreview({ result }: { result: Fields }) {
  const tasks = listOf(result.tasks);
  if (tasks.length === 0) return <Empty>No tasks in the plan yet.</Empty>;
  return (
    <ul className="space-y-2">
      {tasks.map((task) => (
        <li key={String(task.task)}>
          <div className="flex min-w-0 items-baseline gap-2.5">
            <span className="shrink-0 text-muted tabular-nums">{textOf(task.task)}</span>
            <span className="min-w-0 flex-1 truncate text-primary">{textOf(task.title)}</span>
            <span className="shrink-0 text-caption text-muted">{textOf(task.state)}</span>
          </div>
          {listOf(task.workers).map((worker) => (
            <div key={String(worker.worker)} className="min-w-0 pl-5 text-caption text-muted">
              <p className="truncate">
                {[textOf(worker.worker), harnessName(worker.harness), textOf(worker.state)]
                  .filter(Boolean)
                  .join(' · ')}
                {listOf(worker.pending).length > 0 &&
                  ` · ${String(listOf(worker.pending).length)} waiting`}
              </p>
              {textOf(worker.last_report) && (
                <p className="truncate">{textOf(worker.last_report)}</p>
              )}
            </div>
          ))}
        </li>
      ))}
    </ul>
  );
}

function checkCounts(value: unknown): string | undefined {
  const counts = fieldsOf(value);
  const parts = ['passed', 'failed', 'pending'].flatMap((key) =>
    typeof counts[key] === 'number' && counts[key] > 0 ? [`${String(counts[key])} ${key}`] : [],
  );
  return parts.length > 0 ? parts.join(', ') : undefined;
}

// What pr_status answers (leadTools.ts), as the user would say it.
const PR_STATES = new Map([
  ['open', 'Open'],
  ['merged', 'Merged'],
  ['closed', 'Closed'],
]);
const REVIEWS = new Map([
  ['approved', 'Approved'],
  ['changes requested', 'Changes requested'],
  ['review required', 'Waiting for a review'],
  ['none', 'No decision yet'],
]);
const MERGEABLE = new Map([
  ['yes', 'Yes'],
  ['no', 'No, it has conflicts'],
  ['unknown', 'Not known yet'],
]);

function PullRequestPreview({ result }: { result: Fields }) {
  const url = textOf(result.url);
  const number = scalarText(result.number);
  const state = textOf(result.state) ?? '';
  const failing = listOf(result.failures).flatMap((failure) => textOf(failure.name) ?? []);
  return (
    <FieldRows
      rows={[
        [
          'Pull request',
          url ? (
            <ExternalLink url={url}>{number ? `PR #${number}` : 'Open'}</ExternalLink>
          ) : undefined,
        ],
        ['State', state === 'open' && result.draft === true ? 'Draft' : PR_STATES.get(state)],
        ['Checks', checkCounts(result.checks)],
        ['Failing', failing.join(', ') || undefined],
        ['Review', REVIEWS.get(textOf(result.review) ?? '')],
        ['Can merge', MERGEABLE.get(textOf(result.mergeable) ?? '')],
      ]}
    />
  );
}

// What a chat's watch on a pull request does (PrWatchMode), and Auto-fix's own
// status over it, as the user would say them.
const WATCH_MODES = new Map([
  ['notify', 'Watching'],
  ['fix', 'Auto-fix is on'],
  ['once', 'Reports when checks finish'],
  ['off', 'Not watching'],
]);
const AUTO_FIX_STATES = new Map([
  ['settling', 'Waiting for checks and reviewers to finish'],
  ['fixing', 'Working on it'],
  ['paused', 'Paused'],
]);

function WatchPreview({ args, answer }: { args: Fields; answer: Answer }) {
  // Until the call answers, or once it was cut off, show what it asked for: a
  // call that never answered says nothing about the watch.
  if (answer.kind === 'none' || answer.kind === 'interrupted') {
    const number =
      typeof args.pr === 'number' ? args.pr : githubPrUrl.exec(textOf(args.pr) ?? '')?.[1];
    return (
      <FieldRows
        rows={[
          ['Status', answer.kind === 'interrupted' ? 'Interrupted' : 'Checking'],
          ['Asked for', WATCH_MODES.get(textOf(args.mode) ?? '')],
          ['Pull request', number === undefined ? undefined : `PR #${String(number)}`],
        ]}
      />
    );
  }
  const { watches } = answer.kind === 'value' ? fieldsOf(answer.value) : {};
  // Only the tool's own answer can say nothing is watched; anything else is shown as it came.
  if (!Array.isArray(watches)) return <AnswerView answer={answer} />;
  if (watches.length === 0) return <Empty>This chat watches no pull requests.</Empty>;
  return (
    <div className="space-y-2">
      {watches.map(fieldsOf).map((watch, index) => (
        <WatchRows key={textOf(watch.prUrl) ?? index} watch={watch} />
      ))}
    </div>
  );
}

function WatchRows({ watch }: { watch: Fields }) {
  const url = textOf(watch.prUrl);
  const number = scalarText(watch.prNumber);
  return (
    <FieldRows
      rows={[
        [
          'Status',
          AUTO_FIX_STATES.get(textOf(watch.status) ?? '') ??
            WATCH_MODES.get(textOf(watch.mode) ?? ''),
        ],
        [
          'Pull request',
          url && <ExternalLink url={url}>{number ? `PR #${number}` : 'Open'}</ExternalLink>,
        ],
        ['Checks', checkCounts(watch.checks)],
        ['Open threads', scalarText(watch.unresolvedThreads)],
        ['Wakes left', scalarText(watch.wakesRemaining)],
        ['Paused', textOf(watch.pausedReason)],
        ['Error', textOf(watch.error) ?? textOf(watch.lastError)],
      ]}
    />
  );
}

function FieldRows({ rows }: { rows: [string, ReactNode][] }) {
  const shown = rows.filter(([, value]) => value !== undefined && value !== '' && value !== false);
  if (shown.length === 0) return null;
  return (
    <dl className="space-y-1">
      {shown.map(([label, value]) => (
        <div key={label} className="flex min-w-0 items-baseline gap-3">
          <dt className="w-28 shrink-0 truncate text-caption text-muted">{label}</dt>
          <dd className="min-w-0 flex-1 break-words text-secondary">
            {typeof value === 'string' ? <DetailValue>{linkify(value)}</DetailValue> : value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function LibraryResults({ result }: { result: Fields }) {
  const artifacts = listOf(result.artifacts);
  const memory = listOf(result.memory);
  if (artifacts.length === 0 && memory.length === 0)
    return <Empty>Nothing in the Library matched.</Empty>;
  return (
    <ul className="space-y-2">
      {artifacts.map((artifact, index) => (
        <li key={`a${String(index)}`} className="min-w-0">
          <p className="truncate text-primary">{textOf(artifact.title)}</p>
          <MetaLine
            parts={[
              textOf(artifact.kind),
              textOf(artifact.source) ?? textOf(artifact.projectTitle),
            ]}
          />
          {textOf(artifact.snippet) && (
            <p className="line-clamp-2 text-muted">{textOf(artifact.snippet)}</p>
          )}
        </li>
      ))}
      {memory.map((entry, index) => (
        <li key={`m${String(index)}`} className="min-w-0">
          <p className="text-secondary">{textOf(entry.text)}</p>
          <MetaLine parts={['Memory', textOf(entry.kind), textOf(entry.scope)]} />
        </li>
      ))}
    </ul>
  );
}

const TEAM_FILE_NAMES = new Map([
  ['TEAM.md', 'Team notes'],
  ['PLAN.md', 'Plan'],
  ['BRIEF.md', 'Brief'],
  ['HANDOFF.md', 'Handoff'],
]);

// A Project file by what it holds; a note by its title.
function teamFileName(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return TEAM_FILE_NAMES.get(name) ?? humanizeToolName(name.replace(/\.md$/i, ''));
}

function TeamFiles({ result }: { result: Fields }) {
  const files = listOf(result.files).filter((file) => textOf(file.content));
  if (files.length === 0) return <Empty>Nothing written yet.</Empty>;
  return files.map((file, index) => (
    <Section key={String(index)} label={teamFileName(textOf(file.path) ?? '')}>
      <Prose text={textOf(file.content) ?? ''} />
    </Section>
  ));
}

const DELIVERY = new Map([
  ['now', 'Delivered now'],
  ['next-turn', 'Queued for its next turn'],
  ['unknown', 'Sent, but delivery was not confirmed'],
]);

// In a Project its own names stand in for the ids and roles the calls carry.
type InProject = NonNullable<React.ContextType<typeof ProjectTranscript>> | null;

function projectPreview(
  tool: string,
  args: Fields,
  answer: Answer,
  event: TranscriptEvent,
  project: InProject,
): ReactNode {
  const result = answer.kind === 'value' ? fieldsOf(answer.value) : {};
  const { appSessionId } = event;
  switch (tool) {
    case 'message_agent':
      return (
        <div className="space-y-2">
          <MetaLine parts={[DELIVERY.get(textOf(result.delivered) ?? '')]} />
          {textOf(args.text) && <Prose text={textOf(args.text) ?? ''} />}
        </div>
      );
    case 'read_handoff':
      return <HandoffPreview appSessionId={appSessionId} result={result} />;
    case 'update_plan':
      return <PlanPreview args={args} ids={!project} />;
    case 'start_agent': {
      const task = textOf(args.task);
      const who = project ? task && project.taskName(task) : textOf(args.role);
      return <BriefPreview args={args} who={who} />;
    }
    case 'answer_agent':
      return <AnswerPreview args={args} />;
    case 'report':
      return <ReportPreview args={args} />;
    case 'ask':
    case 'ask_user':
      return <QuestionPreview args={args} />;
    case 'request_gate':
      return <GatePreview args={args} />;
    case 'route':
      return <RoutePreview result={result} />;
    case 'check_limits':
      return <UsageCard result={result} readAt={event.endTs ?? event.ts} />;
    case 'list_agents':
      return project ? <project.Agents result={result} /> : <AgentsPreview result={result} />;
    case 'pr_status':
      return <PullRequestPreview result={result} />;
    case 'pr_watch_set':
    case 'pr_watch_status':
      return <WatchPreview args={args} answer={answer} />;
    case 'library_search':
      return <LibraryResults result={result} />;
    case 'read_team':
      return <TeamFiles result={result} />;
    case 'write_note':
      return (
        <div className="space-y-2">
          {textOf(args.title) && <p className="text-primary">{textOf(args.title)}</p>}
          {textOf(args.text) && <Prose text={textOf(args.text) ?? ''} />}
        </div>
      );
    case 'library_add':
      return (
        <FieldRows
          rows={[
            ['Title', textOf(args.title)],
            ['Kind', textOf(args.kind)],
            ['From', textOf(args.path)],
            ['Note', textOf(args.note)],
          ]}
        />
      );
    case 'remember':
      return (
        <FieldRows
          rows={[
            ['Section', textOf(args.section)],
            ['Line', textOf(args.text)],
            ['Replaces', textOf(args.replaces)],
          ]}
        />
      );
    case 'rescue':
      return <MetaLine parts={[harnessName(result.harness), textOf(result.model)]} />;
    default: {
      // The tools whose words are the whole call: a message, a verification,
      // a reason, a note.
      const words =
        textOf(args.text) ?? textOf(args.summary) ?? textOf(args.reason) ?? textOf(args.note);
      return words ? <Prose text={project ? project.namesIn(words) : words} /> : null;
    }
  }
}

// Another chat as it stands: one line of where it is, what it waits on, and
// the end of its last reply. Its id and exact values are in the line's hover.
function SessionReadPreview({ result }: { result: Fields }) {
  const harness = textOf(result.harness);
  const effort = textOf(result.reasoningEffort);
  const folder = textOf(result.folder);
  const waiting = fieldsOf(result.waitingOn);
  const questions = listOf(waiting.questions).flatMap((item) => textOf(item.question) ?? []);
  const reply = textOf(result.lastReply);
  const details = Object.entries(result).flatMap(([key, value]) => {
    const readable = readableScalar(key, value);
    return readable && key !== 'lastReply'
      ? [`${humanizeToolName(key)}: ${readable.full ?? readable.text}`]
      : [];
  });
  return (
    <div className="space-y-2">
      <MetaLine
        title={details.join('\n')}
        parts={[
          textOf(result.status),
          harness && (harnessName(harness) ?? harness),
          textOf(result.modelId),
          effort && `${humanizeToolName(effort)} effort`,
          folder && pathFileName(folder),
          readableScalar('updated', result.updated)?.text,
        ]}
      />
      {'approval' in waiting && <p className="text-secondary">Waiting for your approval</p>}
      {questions.map((question) => (
        <p key={question} className="text-secondary">
          Asks: {question}
        </p>
      ))}
      {textOf(result.interrupted) && (
        <p className="text-secondary">Interrupted: {textOf(result.interrupted)}</p>
      )}
      {reply && (
        <Section
          label={result.lastReplyTruncated === true ? 'End of its last reply' : 'Last reply'}
        >
          <Prose quiet text={reply} />
        </Section>
      )}
      {textOf(result.transcript) && <Empty>{textOf(result.transcript)}</Empty>}
    </div>
  );
}

function chatPreview(
  tool: string,
  args: Fields,
  answer: Answer,
  event: TranscriptEvent,
): ReactNode {
  const result = answer.kind === 'value' ? fieldsOf(answer.value) : {};
  switch (tool) {
    case 'session_send': {
      const answers = textsOf(args.answers);
      const images = textsOf(args.images);
      return (
        <div className="space-y-2">
          {answers.length > 0 && <p className="text-secondary">Answered {answers.join(', ')}</p>}
          {textOf(args.text) && <Prose text={textOf(args.text) ?? ''} />}
          <ImageStrip images={images.map(fileImageReference)} />
        </div>
      );
    }
    case 'session_read':
      return <SessionReadPreview result={result} />;
    case 'check_limits':
      return <UsageCard result={result} readAt={event.endTs ?? event.ts} />;
    case 'pr_watch_set':
    case 'pr_watch_status':
      return <WatchPreview args={args} answer={answer} />;
    case 'secret_request':
      return (
        <FieldRows
          rows={[
            ['Secret', textOf(args.label)],
            ['Variable', textOf(args.name)],
            ['Why', textOf(args.reason)],
          ]}
        />
      );
    default:
      return null;
  }
}

function libraryPreview(tool: string, args: Fields, result: Fields): ReactNode {
  switch (tool) {
    case 'memory_search':
      return <LibraryResults result={{ memory: result.entries }} />;
    case 'artifact_search':
      return <LibraryResults result={result} />;
    case 'memory_get':
      return result.found === false ? (
        <Empty>No memory has that id.</Empty>
      ) : (
        <LibraryResults result={{ memory: [result.entry] }} />
      );
    case 'artifact_read': {
      const content = textOf(result.content);
      return (
        <div className="space-y-2">
          <MetaLine
            parts={[
              textOf(result.kind),
              typeof result.version === 'number' ? `Version ${String(result.version)}` : undefined,
            ]}
          />
          {content ? (
            <Prose text={content} />
          ) : (
            textOf(result.objectPath) && (
              <p className="break-all text-secondary">{textOf(result.objectPath)}</p>
            )
          )}
        </div>
      );
    }
    case 'memory_note':
    case 'memory_remember':
    case 'memory_update':
      return (
        <FieldRows
          rows={[
            ['Memory', textOf(args.text)],
            ['When', textOf(args.when)],
            ['Evidence', textOf(args.evidence)],
            ['Why', textOf(args.reason)],
          ]}
        />
      );
    case 'artifact_save':
      return (
        <FieldRows
          rows={[
            ['Title', textOf(args.title)],
            ['Kind', textOf(args.kind)],
            ['Note', textOf(args.note)],
          ]}
        />
      );
    default:
      return null;
  }
}

function droidexPreview(
  droidex: DroidexTool,
  args: Fields,
  answer: Answer,
  event: TranscriptEvent,
  project: InProject,
): ReactNode {
  if (droidex.family === 'project')
    return projectPreview(droidex.tool, args, answer, event, project);
  if (droidex.family === 'chat') return chatPreview(droidex.tool, args, answer, event);
  return libraryPreview(droidex.tool, args, answer.kind === 'value' ? fieldsOf(answer.value) : {});
}

// A command run with saved secrets answers with what a terminal shows, so it
// opens onto the terminal card. Declined or still waiting, it is words.
function secretRunOf(args: Fields, answer: Answer) {
  const result = answer.kind === 'value' ? fieldsOf(answer.value) : {};
  if (result.status !== 'ran') return undefined;
  const argv = Array.isArray(args.argv) ? args.argv.filter((arg) => typeof arg === 'string') : [];
  const streams = [result.stdout, result.stderr].filter(
    (text): text is string => typeof text === 'string' && text.trim().length > 0,
  );
  return {
    code: argv.join(' '),
    output: streams.join('\n'),
    exitCode: typeof result.exitCode === 'number' ? result.exitCode : null,
    signal: textOf(result.signal),
    truncated: result.truncated === true,
  };
}

// A command run on another PC opens like one run here. Refused or still
// waiting for an answer, it has no status.
function remoteRunOf(args: Fields, answer: Answer) {
  const result = answer.kind === 'value' ? fieldsOf(answer.value) : {};
  if (!textOf(result.status)) return undefined;
  const installs = listOf(result.installErrors).map(
    ({ dir, error }) => `Install failed (${String(dir)}): ${String(error)}`,
  );
  return {
    code: textOf(args.command),
    output: [result.error, ...installs, result.tail]
      .filter((text) => typeof text === 'string')
      .join('\n'),
    exitCode: typeof result.exitCode === 'number' ? result.exitCode : null,
    notSent: textOf(result.notSent),
  };
}

/* ── The detail ── */

// A refusal reads as its words when that is all it says: plain text, or
// `{ ok: false, error }`. One that says more opens the same field preview.
function FailurePanel({ answer }: { answer: Answer }) {
  const value = answer.kind === 'value' ? readableFailure(answer.value) : undefined;
  // `ok: false` only repeats what the row already says.
  const details = Object.entries(value ?? {}).filter(
    ([key, item]) => !(key === 'ok' && typeof item === 'boolean') && !isBlank(item),
  );
  const [key, item] = details.length === 1 ? details[0] : [];
  const said = key === 'error' || key === 'message' ? textOf(item) : undefined;
  const words =
    answer.kind === 'text' || answer.kind === 'interrupted' ? textOf(answer.text) : said;
  if (words !== undefined || details.length === 0) return <FailureMessage text={words ?? ''} />;
  return (
    <ToolPanel className="text-body">
      <FieldValue value={Array.isArray(value) ? value : Object.fromEntries(details)} depth={0} />
    </ToolPanel>
  );
}

// The tools a tool search loaded, by name, with their server muted beside each.
function LoadedTools({ tools }: { tools: LoadedTool[] }) {
  return (
    <ul className="space-y-1">
      {tools.map((tool, index) => (
        <li key={String(index)} className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 truncate text-secondary">{tool.name}</span>
          {tool.server && <span className="shrink-0 text-muted">{tool.server}</span>}
        </li>
      ))}
    </ul>
  );
}

export default function ToolDetail({
  event,
  output,
  images = [],
  error,
  interrupted = false,
  onEmpty,
}: {
  event: TranscriptEvent;
  output: string;
  images?: string[];
  error: boolean;
  interrupted?: boolean;
  /** Called when the call carries nothing to show, so its row stops offering to open. */
  onEmpty: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // What shows is decided by many previews, so the rendered result is what is checked.
  useLayoutEffect(() => {
    const shown = ref.current;
    if (shown && !shown.textContent.trim() && images.length === 0) onEmpty();
  });
  const args = fieldsOf(event.toolArgs);
  const answer: Answer = interrupted
    ? { kind: 'interrupted', text: output.trim() }
    : readAnswer(output);
  const droidex = droidexTool(event.toolName);
  const project = useContext(ProjectTranscript);
  const loaded = loadedToolsOf(event.toolName, event.toolArgs);
  // A run with secrets is a terminal card of its own, not fields on a panel.
  const secretRun = droidex?.tool === 'secret_run' && !error && secretRunOf(args, answer);
  if (secretRun)
    return (
      <div ref={ref}>
        <ToolCallCard {...secretRun} prompt preserveAnsiBreaks />
      </div>
    );
  const remoteRun = droidex?.tool === 'run_on' && remoteRunOf(args, answer);
  if (remoteRun) {
    const { notSent, ...run } = remoteRun;
    return (
      <div ref={ref} className="space-y-2">
        {notSent && <p className="break-words text-body text-muted">Stayed here: {notSent}</p>}
        <ToolCallCard {...run} prompt error={error} />
      </div>
    );
  }
  let body: ReactNode;
  if (loaded.length > 0) {
    if (!error) body = <LoadedTools tools={loaded} />;
  } else if (droidex && !error) {
    body = droidexPreview(droidex, args, answer, event, project) ?? <AnswerView answer={answer} />;
  } else if (!droidex) {
    body = callPreview(unsaidArgs(event.toolName, args), error ? { kind: 'none' } : answer);
  }
  return (
    <div ref={ref} className="space-y-2">
      <ImageStrip images={images} />
      {body && (
        <ToolPanel
          // Usage meters read at the width of the chat's other cards, not as a table.
          className={cn(
            // A picture on its own needs no panel.
            'space-y-2 text-body empty:hidden',
            droidex?.tool === 'check_limits' && 'max-w-chat-card',
          )}
        >
          {body}
        </ToolPanel>
      )}
      {error && <FailurePanel answer={answer} />}
    </div>
  );
}
