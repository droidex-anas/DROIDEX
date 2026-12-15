import { createContext } from 'react';
import { githubPrUrl, type TranscriptEvent } from '@droidex/protocol';
import {
  PROJECT_WAKE_PREFIX,
  projectWakeSections,
  WORKER_WAKE,
} from '../../components/transcript/chatNoticeText';
import { droidexTool, toolResult } from '../../lib/tools';

/* What passes between a Project's lead and its workers, read from the lead's
   chat: a worker's report or question arrives in a wake, and the lead answers
   a question with answer_agent, naming the question's request id. */

// How a worker's report, question or request opens in the lead's wake
// (ProjectService.report, workerTools.ask, ProjectRuntime.wakeForWorkerPrompt);
// older chats name only the task.
const WORKER_LINE =
  /^(T[1-9][0-9]?)(?: \((W[1-9][0-9]*)[^)]*\))? (?:reported ([a-z ]+?)|(?:choice|blocker) \(request ([^)\s]+)\)|is asking (for permission|a question) \(([^)\s]+)\)): /;
// What ProjectRuntime tells the lead to do about a harness's request, which is the lead's to read.
const LEAD_HINT = 'Check list_agents';

// A report's status (formats.ts HANDOFF_STATUSES) as what the worker did.
export const REPORTED = new Map([
  ['done', 'finished'],
  ['blocked', 'is blocked'],
  ['needs input', 'needs a decision'],
  ['stopped', 'stopped'],
  ['working', 'sent an update'],
]);

export type WorkerWake =
  | { kind: 'report'; taskId: string; workerId?: string; status: string; message: string }
  | {
      kind: 'question';
      taskId: string;
      workerId?: string;
      requestId: string;
      question: string;
      options: string[];
      /** The worker's harness asks to run something, rather than the worker asking a question. */
      permission: boolean;
    };

/** A worker's report or question, from its wake section; undefined for words of another shape. */
export function workerWake(body: string): WorkerWake | undefined {
  const text = body.trim();
  const line = WORKER_LINE.exec(text);
  if (!line) return undefined;
  const [opening, taskId, workerId, status, choiceId, asking, askingId] = line;
  const rest = text.slice(opening.length);
  const who = { taskId, ...(workerId && { workerId }) };
  if (status) return { kind: 'report', ...who, status, message: rest };
  const permission = asking === 'for permission';
  const lines = rest.split('\n').filter((entry) => !entry.startsWith(LEAD_HINT));
  // A harness's request is a command or a diff, whose own lines may open with a dash.
  const isOption = (entry: string) => !permission && entry.startsWith('- ');
  return {
    kind: 'question',
    ...who,
    requestId: choiceId || askingId,
    question: lines
      .filter((entry) => !isOption(entry))
      .join('\n')
      .trim(),
    options: lines.filter(isOption).map((entry) => entry.slice(2).trim()),
    permission,
  };
}

// How the pull request watcher words what changed (ProjectWakeQueue.changes),
// with the note the lead set on the wake after it (ProjectService.firePullRequestWake).
const WATCHED = /^(https:\/\/\S+?)(?:: ([\s\S]*)|\s|$)/;
const REVIEW = 'review decision is now ';
const REVIEW_DECISIONS = new Map([
  ['APPROVED', 'approved'],
  ['CHANGES_REQUESTED', 'changes requested'],
  ['REVIEW_REQUIRED', 'review required'],
  ['none', 'review cleared'],
]);
// The changes that ask someone to act.
const NEEDS_WORK = new Set(['checks failed', 'changes requested']);

export interface PullRequestChange {
  url: string;
  number: string;
  changes: { said: string; warn: boolean }[];
  note?: string;
}

/** What changed on a watched pull request, from its wake section; undefined for other words. */
export function pullRequestChange(body: string): PullRequestChange | undefined {
  const watched = WATCHED.exec(body.trim());
  if (!watched) return undefined;
  const [, url, text = ''] = watched;
  const number = githubPrUrl.exec(url)?.[1];
  if (!number) return undefined;
  const note = /\. \(([\s\S]*)\)$/.exec(text);
  const reasons = note ? text.slice(0, note.index) : text.replace(/\.$/, '');
  const changes = reasons
    .split('; ')
    .filter(Boolean)
    .map((reason) => {
      let said = reason;
      if (reason.startsWith(REVIEW)) {
        const decision = reason.slice(REVIEW.length);
        said = REVIEW_DECISIONS.get(decision) ?? decision.toLowerCase().replaceAll('_', ' ');
      }
      return { said, warn: NEEDS_WORK.has(said) };
    });
  return {
    url,
    number,
    changes,
    ...(note?.[1] && { note: note[1] }),
  };
}

export interface AnswerStep {
  call: TranscriptEvent;
  result: TranscriptEvent | undefined;
}

export interface LeadConversation {
  /** The lead's answer to each request, by its id; one still on its way has no result. */
  answers: ReadonlyMap<string, AnswerStep>;
  /** A request the lead put to the user as a question of its own, by id, with that question's id. */
  passed: ReadonlyMap<string, string>;
  /** The wake of each worker's latest report, by worker id. */
  latestReports: ReadonlyMap<string, string>;
  /** The events of answers drawn under the question they answer, which the chat leaves out. */
  answersShown: ReadonlySet<string>;
}

// The conversation while it is read, with the questions still open.
interface Reading {
  answers: Map<string, AnswerStep>;
  passed: Map<string, string>;
  latestReports: Map<string, string>;
  answersShown: Set<string>;
  open: Map<string, string>;
}

export function leadConversation(events: readonly TranscriptEvent[]): LeadConversation {
  // A harness may use a tool-use id again in a later turn, so a result goes with the call before it.
  const results = new Map<TranscriptEvent, TranscriptEvent>();
  const calls = new Map<string, TranscriptEvent>();
  for (const event of events) {
    if (!event.toolUseId) continue;
    if (event.kind === 'tool_call') calls.set(event.toolUseId, event);
    const call = event.kind === 'tool_result' ? calls.get(event.toolUseId) : undefined;
    if (call) results.set(call, event);
  }
  const read: Reading = {
    answers: new Map(),
    passed: new Map(),
    latestReports: new Map(),
    answersShown: new Set(),
    // Questions shown in the chat and not answered yet, with the task each is about.
    open: new Map(),
  };
  for (const event of events) {
    if (event.kind === 'text' && event.author === 'user') readWake(event, read);
    const result = results.get(event);
    if (event.kind === 'tool_call' && !result?.isError && !result?.interrupted)
      readCall(event, result, read);
  }
  return read;
}

// What a worker said in a wake: a question opens, a report becomes its worker's latest.
function readWake(event: TranscriptEvent, { open, latestReports }: Reading) {
  if (!event.text?.includes(PROJECT_WAKE_PREFIX)) return;
  for (const section of projectWakeSections(event.text)) {
    const wake = section.head === WORKER_WAKE ? workerWake(section.body) : undefined;
    // An older chat's question names no worker and has no row, so its answer keeps its own.
    if (wake?.kind === 'question' && wake.workerId) open.set(wake.requestId, wake.taskId);
    else if (wake?.kind === 'report' && wake.workerId && section.wake)
      latestReports.set(wake.workerId, section.wake);
  }
}

// What the lead did about an open question: answered it, or asked the user about its task.
function readCall(call: TranscriptEvent, result: TranscriptEvent | undefined, read: Reading) {
  const tool = droidexTool(call.toolName);
  if (tool?.family !== 'project') return;
  const args = argsOf(call);
  if (tool.tool === 'answer_agent' && typeof args.request_id === 'string') {
    read.answers.set(args.request_id, { call, result });
    if (!read.open.delete(args.request_id)) return;
    read.answersShown.add(call.id);
    if (result) read.answersShown.add(result.id);
  } else if (tool.tool === 'ask_user' && typeof args.task === 'string') {
    const waiting = toolResult(result?.text).waiting_id;
    if (typeof waiting !== 'string') return;
    for (const [request, task] of read.open)
      if (task === args.task) read.passed.set(request, waiting);
  }
}

/** What the lead answered: the option it chose and its words, or the note on its decision. */
export function answerWords(args: Record<string, unknown>): string {
  return [args.option, args.text]
    .filter((part): part is string => typeof part === 'string' && part.trim() !== '')
    .join('\n\n');
}

export function argsOf(call: TranscriptEvent): Record<string, unknown> {
  return call.toolArgs && typeof call.toolArgs === 'object'
    ? (call.toolArgs as Record<string, unknown>)
    : {};
}

/** The lead's chat around its rows: what passed in it, and where its rows lead. */
export interface LeadThreadValue {
  conversation: LeadConversation;
  /** The lead is taking a turn, so a step without its result is on its way. */
  live: boolean;
  openWorker: (workerId: string) => void;
  /** Brings what waits on the user into view. */
  showWaiting: () => void;
}

export const LeadThread = createContext<LeadThreadValue | null>(null);
