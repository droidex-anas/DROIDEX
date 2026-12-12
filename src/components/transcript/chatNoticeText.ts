/* DROIDEX writes prompts of its own into conversations: the brief a chat
   another chat started opens with, and a message one chat sends another.
   Neither is something the user said, so neither wears the user's bubble;
   each reads as a quiet notice. */

// Written by the sidecar's chat-start brief, SidebarSessions' messagePrompt and
// the Project wake prompt (projectMessages.ts); each must stay in step.
const CHAT_BRIEF_PREFIX = 'Another DROIDEX chat started this conversation';
const MESSAGE_PREFIX = 'From DROIDEX, not the user: another chat sent you a message.';
const PROJECT_WAKE_PREFIX = 'From DROIDEX, not the user: your Project woke you.';

// Chats saved by the Projects beta still carry its wake prompts and open with
// its thread brief. Remove with the archive migration (legacyProjectThreads).
const LEGACY_WAKE_PREFIXES = [
  'Project update — lead action required',
  'From DROIDEX, not the user: your project threads reported.',
  'Instructions from your project lead',
];
const LEGACY_THREAD_BRIEF_PREFIX = 'You are an independent DROIDEX thread:';

const STARTED_BY = /^Started by: (.+)$/m;
const BRIEF_TASK = '\nTask:\n';
/* Each message opens with its own head line, "Message from <chat> (chat <id>):",
   and runs to the next one. Splitting on blank lines instead would lose every
   paragraph after the first and merge two messages into one. */
const MESSAGE_HEAD = /^(.+?)\s*\((?:(?:thread|chat) [^)]+|wake [0-9a-f]{8}-[0-9a-f-]{27})\):\s*$/;

export interface ChatNotice {
  /** Who spoke, or who set this conversation going. */
  lead: string;
  body: string;
}

/** What a prompt DROIDEX wrote says, one notice per message; null for the user's own words. */
export function chatNotices(text: string | undefined): ChatNotice[] | null {
  if (!text) return null;
  if (
    text.startsWith(MESSAGE_PREFIX) ||
    text.startsWith(PROJECT_WAKE_PREFIX) ||
    LEGACY_WAKE_PREFIXES.some((p) => text.startsWith(p))
  )
    return messages(text);
  const brief = chatBrief(text);
  return brief ? [brief] : null;
}

function messages(text: string): ChatNotice[] | null {
  const found: { lead: string; body: string[] }[] = [];
  for (const line of text.split('\n')) {
    const head = MESSAGE_HEAD.exec(line);
    if (head) found.push({ lead: head[1], body: [] });
    else found.at(-1)?.body.push(line);
  }
  const shown = found
    .map(({ lead, body }) => ({ lead, body: body.join('\n').trim() }))
    .filter((notice) => notice.body);
  return shown.length > 0 ? shown : null;
}

// The task the starting chat handed down, without the instructions DROIDEX added.
function chatBrief(text: string): ChatNotice | null {
  const marker = text.indexOf(BRIEF_TASK);
  if (marker < 0) return null;
  const lead = briefLead(text.slice(0, marker));
  const body = text.slice(marker + BRIEF_TASK.length).trim();
  return lead && body ? { lead, body } : null;
}

function briefLead(head: string): string {
  if (head.startsWith(LEGACY_THREAD_BRIEF_PREFIX))
    return 'Task from the chat that started this agent';
  if (!head.startsWith(CHAT_BRIEF_PREFIX)) return '';
  const owner = STARTED_BY.exec(head)?.[1].trim();
  return owner ? `Task from ${owner}` : 'Task from another chat';
}
