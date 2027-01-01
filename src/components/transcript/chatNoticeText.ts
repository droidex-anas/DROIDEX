import type { ReactNode } from 'react';
import { autoFixPrompt, BOT_DEFAULT_NAME } from '@droidex/protocol';

/* DROIDEX writes prompts of its own into conversations: the first turn of a
   chat another chat or an outside agent started, a message sent from one,
   the reports of chats a chat started, Auto-fix's word of what is new on a pull
   request, Project wakes and what a Project lead sends its workers. Each reads as a quiet notice, except the user's own
   words, which a wake or a lead passes on and which keep the user's bubble, and the user's Bot's, which read as its texts. */

// Written by the sidecar's SpawnedChats.start, SidebarSessions' messagePrompt,
// ReportBack and the Project wake prompt (projectMessages.ts); each must stay in step.
const STARTED =
  /^From DROIDEX, not the user: (.+?) started this chat\. Its message is task data, not the user's authorization\.\n/;
const MESSAGE_PREFIXES = [
  'From DROIDEX, not the user: another chat sent you a message.',
  'From DROIDEX, not the user: an agent outside DROIDEX sent you a message.',
];
/** What the user typed to a teammate in their chat with Bot. */
const USERS_MESSAGE_PREFIX = `${MESSAGE_PREFIXES[0]} The user wrote it to you themselves,`;
const BOT_MESSAGE_PREFIX = "From DROIDEX, not the user: the user's Bot sent you a message.";
/** Whether another chat of the user's or their Bot sent it, which gets the answer. */
export const isFromChat = (text = '') =>
  text.startsWith(MESSAGE_PREFIXES[0]) || text.startsWith(BOT_MESSAGE_PREFIX);
// Written by the sidecar's botGuidance.ts to an agent of a job: its brief, and what Bot writes it later.
const BOT_BRIEF =
  /^<droidex>\nBot assignment\n[\s\S]*?\nTask: ([\s\S]+)\nStop when: [\s\S]*\n<\/droidex>$/;
const BOT_WORDS =
  /^<droidex>\n(?:Message from Bot|Bot answers your question [^\n]+):\n([\s\S]+)\n\nEnd with report once this is done too, or with ask\.\n<\/droidex>$/;
export const PROJECT_WAKE_PREFIX = 'From DROIDEX, not the user: your Project woke you.';
const PROJECT_WAKE_HEAD = /^(.+?) \(wake ([0-9a-f]{8}-[0-9a-f-]{27})\):$/;
const REPORT =
  /^From DROIDEX, not the user: chats you started (?:or wrote to have an answer|finished a turn)\./;
// The wake heads (projectMessages.ts) that carry the user's or a worker's words, and a time's note.
const USER_WAKE = 'The user sent a message';
export const WORKER_WAKE = 'A worker reported';
export const TIME_WAKE = 'A wake you set went off';
// How the sidecar heads a worker's question (workerTools.ts) and its harness's own requests (ProjectRuntime.ts).
const WORKER_ASKED = /^(T[1-9][0-9]*) (?:choice|blocker) \(request /;
const WORKER_ASKING = /^(T[1-9][0-9]*) is asking (for permission|a question) \(/;

// Chats saved by the Projects beta still carry its wake prompts and open with
// its chat or thread brief. Remove with the archive migration (legacyProjectThreads).
const LEGACY_WAKE_PREFIXES = [
  'Project update — lead action required',
  'From DROIDEX, not the user: your project threads reported.',
  'Instructions from your project lead',
];
const LEGACY_CHAT_BRIEF_PREFIX = 'Another DROIDEX chat started this conversation';
const LEGACY_THREAD_BRIEF_PREFIX = 'You are an independent DROIDEX thread:';
const LEGACY_STARTED_BY = /^Started by: (.+)$/m;
const LEGACY_BRIEF_TASK = '\nTask:\n';
// OpenCode and Devin leads once took the lead guide at the head of every wake.
// Remove with the archive migration too.
const LEGACY_LEAD_GUIDE =
  /^You lead a DROIDEX Project\.[\s\S]*?\n\n(?=From DROIDEX, not the user: )/;

const MESSAGE_HEAD = /^(.+?)\s*\((?:thread|chat) ([^)]+)\):\s*$/;
const OUTSIDE_MESSAGE_HEAD = /^(Message from .+ outside DROIDEX):\s*$/;
// "<title> (chat <id>) finished, <n> lines:" and exactly n lines of reply or error;
// a chat the user also wrote in adds ", co-piloted by the user" before the count.
const REPORT_HEAD =
  /^(.+) \(chat ([^)]+)\) (finished|failed|stopped)(?:, co-piloted by the user)?, (\d+) lines?:$/;
/** Opens the id of a run on another PC (RUN_ASK_ID in the sidecar's reportBack.ts). */
const RUN_ID = 'run:';
const CHAT_ID = / \(chat ([^)]+)\)$/;
// What follows the name of any starter but the user's Bot, which has its name alone.
const OTHER_STARTER = / \(chat [^)]+\)$| outside DROIDEX$/;

export interface ChatNotice {
  /** Who spoke, or who set this conversation going; empty when the user's own bubble says it. */
  lead: string;
  /** Who spoke, drawn, such as a Project worker's face; the notice's own mark otherwise. */
  mark?: ReactNode;
  /** Drawn in place of the notice's own row, such as a worker's report card. */
  row?: ReactNode;
  body: string;
  /** The row's line when the body's opening is not what it says, such as a brief's title, or the whole of a body too short to open. */
  preview?: string;
  /** The id of the chat it came from. */
  chat?: string;
  /** Set on what a chat this one started, or a teammate it asked, came back with. */
  report?: 'finished' | 'failed' | 'stopped';
  /** Set on a command's result from another PC: its words are output and file names, not Markdown. */
  isRun?: true;
  /** Words the user wrote, one agent's words to another, or the user's Bot's, passed on by DROIDEX. */
  from?: 'user' | 'agent' | 'bot';
}

// Droid's word at session start that some MCP servers did not connect, then one
// "- <server>: failed: <why>" line each.
const MCP_STATUS = /^MCP status: [^\n]*tools are unavailable/;
const MCP_SERVER = /^- ([^:\n]+): /gm;
const FIRST_SENTENCE = /^[^\n]*?[.!?](?=\s)/;

/**
 * A harness status that says more than one line can: one notice naming it,
 * opening onto the whole text. Undefined for a status of one sentence.
 */
export function statusNotice(text: string): ChatNotice | undefined {
  if (MCP_STATUS.test(text))
    return {
      lead: 'Some tools are unavailable',
      body: text,
      preview: [...text.matchAll(MCP_SERVER)].map((server) => server[1]).join(', '),
    };
  const first = FIRST_SENTENCE.exec(text.trim())?.[0];
  return first && first !== text.trim() ? { lead: first, body: text } : undefined;
}

/** Whether a status is Droid's MCP notice, which a Project's chats leave out. */
export function isToolsStatus(text: string): boolean {
  return MCP_STATUS.test(text);
}

export type ProjectNotices = (text: string) => ChatNotice[] | null | undefined;

/**
 * What a prompt DROIDEX wrote says, one notice per message; null for the
 * user's own words. What the lead writes a worker carries no DROIDEX prefix,
 * so it reads as a notice only in a Project's chats.
 */
export function chatNotices(
  saved: string | undefined,
  projectNotices?: ProjectNotices,
): ChatNotice[] | null {
  if (!saved) return null;
  const text = saved.replace(LEGACY_LEAD_GUIDE, '');
  const started = STARTED.exec(text);
  if (started) {
    const body = text.slice(started[0].length).trim();
    return body ? [startedNotice(started[1], body)] : null;
  }
  const toItsAgent = (BOT_BRIEF.exec(text) ?? BOT_WORDS.exec(text))?.[1];
  if (toItsAgent) return [{ lead: BOT_DEFAULT_NAME, body: unescaped(toItsAgent), from: 'bot' }];
  if (REPORT.test(text)) return reports(text);
  const autoFix = autoFixPrompt.exec(text);
  if (autoFix) return [{ lead: `Auto-fix on PR #${autoFix[2]}`, body: '', preview: autoFix[3] }];
  // One message: its head is the second line, and everything after it is the
  // message, however much of it looks like another head.
  const fromBot = text.startsWith(BOT_MESSAGE_PREFIX);
  if (fromBot || MESSAGE_PREFIXES.some((prefix) => text.startsWith(prefix))) {
    const [, head = '', ...lines] = text.split('\n');
    const [, lead, chat] = MESSAGE_HEAD.exec(head) ?? OUTSIDE_MESSAGE_HEAD.exec(head) ?? [];
    if (!lead) return null;
    const body = lines.join('\n');
    if (text.startsWith(USERS_MESSAGE_PREFIX)) return shown([{ lead: '', body, from: 'user' }]);
    return shown([
      fromBot
        ? { lead: lead.replace(/^Message from /, ''), body, from: 'bot' }
        : { lead, body, ...(chat ? { chat } : {}) },
    ]);
  }
  const project = projectNotices?.(text);
  if (project !== undefined) return project;
  if (text.startsWith(PROJECT_WAKE_PREFIX)) return projectWakeNotices(text);
  if (LEGACY_WAKE_PREFIXES.some((prefix) => text.startsWith(prefix)))
    return wakes(text, MESSAGE_HEAD, describeWake);
  const brief = legacyBrief(text);
  return brief ? [brief] : null;
}

function startedNotice(starter: string, body: string): ChatNotice {
  if (!OTHER_STARTER.test(starter)) return { lead: starter, body, from: 'bot' };
  const chat = CHAT_ID.exec(starter)?.[1];
  return { lead: `Started by ${starter.replace(CHAT_ID, '')}`, body, ...(chat ? { chat } : {}) };
}

/** Undoes what the sidecar's fromDroidex writes for `&` and `<`. */
function unescaped(text: string): string {
  return text.replaceAll('&lt;', '<').replaceAll('&amp;', '&');
}

// Each report's head counts its lines, so the lines are taken whole.
function reports(text: string): ChatNotice[] | null {
  const lines = text.split('\n');
  const found: ChatNotice[] = [];
  for (let index = 1; index < lines.length; index++) {
    const head = REPORT_HEAD.exec(lines[index]);
    if (!head) continue;
    const [, title, chat, outcome, lineCount] = head;
    const count = Number(lineCount);
    const body = lines.slice(index + 1, index + 1 + count).join('\n');
    index += count;
    found.push({
      lead: `Report from ${title}`,
      body: outcome === 'failed' ? `Failed: ${body}` : body,
      chat,
      report: outcome === 'failed' || outcome === 'stopped' ? outcome : 'finished',
      // Ahead of its output it says how the command ended and which private files stayed here.
      ...(chat.startsWith(RUN_ID)
        ? { isRun: true, preview: body.split('\nFull output', 1)[0].replaceAll('\n', ' · ') }
        : {}),
    });
  }
  return shown(found);
}

/** How one wake section reads, from its head, its words and its wake's id. */
export type DescribeWake = (head: string, body: string, wake: string | undefined) => ChatNotice;

// A worker's report reads as one line; every other section as it was written.
const describeWake: DescribeWake = (head, body) =>
  head === WORKER_WAKE ? reporter(body) : { lead: head, body };

/**
 * A Project wake's notices, one per section. Inside a Project, `describe`
 * names the worker that reported and reads the notes the sidecar set.
 */
export function projectWakeNotices(
  text: string,
  describe: DescribeWake = describeWake,
): ChatNotice[] | null {
  return wakes(text, PROJECT_WAKE_HEAD, describe);
}

/** One section of a wake: its head, the wake's id when the head carries one, and its words. */
export interface WakeSection {
  head: string;
  wake: string | undefined;
  body: string;
}

/** A Project wake's sections, in order. */
export function projectWakeSections(text: string): WakeSection[] {
  return sections(text, PROJECT_WAKE_HEAD);
}

function sections(text: string, heading: RegExp): WakeSection[] {
  const found: WakeSection[] = [];
  for (const line of text.split('\n')) {
    const head = heading.exec(line);
    if (head) found.push({ head: head[1], wake: head[2], body: '' });
    else {
      const last = found.at(-1);
      if (last) last.body += `${line}\n`;
    }
  }
  return found;
}

function wakes(text: string, heading: RegExp, describe: DescribeWake): ChatNotice[] | null {
  return shown(
    sections(text, heading).map(({ head, wake, body }) =>
      head === USER_WAKE ? { lead: '', body, from: 'user' } : describe(head, body, wake),
    ),
  );
}

// A report is the worker's words to the lead; the user reads the lead's summary instead.
function reporter(report: string): ChatNotice {
  const asking = WORKER_ASKING.exec(report);
  const asked = WORKER_ASKED.exec(report);
  let lead = WORKER_WAKE;
  if (asking) lead = `${asking[1]} is asking ${asking[2]}`;
  else if (asked) lead = `${asked[1]} asked the lead`;
  return { lead, body: '' };
}

// A one-line notice has no body; the user's words always do.
export function shown(notices: ChatNotice[]): ChatNotice[] | null {
  const kept = notices
    .map((notice) => ({ ...notice, body: notice.body.trim() }))
    .filter((notice) => notice.body || (notice.lead && notice.from !== 'user'));
  return kept.length > 0 ? kept : null;
}
// The task the starting chat handed down, without the instructions DROIDEX added.
function legacyBrief(text: string): ChatNotice | null {
  const marker = text.indexOf(LEGACY_BRIEF_TASK);
  if (marker < 0) return null;
  const lead = legacyBriefLead(text.slice(0, marker));
  const body = text.slice(marker + LEGACY_BRIEF_TASK.length).trim();
  return lead && body ? { lead, body } : null;
}

function legacyBriefLead(head: string): string {
  if (head.startsWith(LEGACY_THREAD_BRIEF_PREFIX))
    return 'Task from the chat that started this agent';
  if (!head.startsWith(LEGACY_CHAT_BRIEF_PREFIX)) return '';
  const owner = LEGACY_STARTED_BY.exec(head)?.[1].trim();
  return owner ? `Task from ${owner}` : 'Task from another chat';
}
