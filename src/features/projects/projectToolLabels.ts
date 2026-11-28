import type { ToolCallLabel } from '../../lib/tools';
import { messagePreview } from './threadNotices';

/* How the app's own project and chat tools read in a transcript: what the
   agent did and to which agent or chat by name, in place of a tool name, an
   argument name and an id. */

type Wording = readonly [verb: string, liveVerb: string];

// Tools that act on one thread or chat, which the row then names.
const ON_A_CONVERSATION: Readonly<Record<string, Wording>> = {
  thread_send: ['Messaged', 'Messaging'],
  thread_read: ['Read', 'Reading'],
  thread_stop: ['Stopped', 'Stopping'],
  thread_answer: ['Answered', 'Answering'],
  thread_configure: ['Changed settings of', 'Changing settings of'],
  session_send: ['Messaged', 'Messaging'],
  session_read: ['Read', 'Reading'],
  session_stop: ['Stopped', 'Stopping'],
};

// Tools that say something worth reading, and the argument that holds it.
const WITH_TEXT: Readonly<Record<string, readonly [...Wording, argument: string]>> = {
  thread_spawn: ['Started agent', 'Starting agent', 'title'],
  todo_add: ['Added to-do', 'Adding to-do', 'text'],
  note_add: ['Noted', 'Noting', 'text'],
  memory_add: ['Remembered', 'Remembering', 'text'],
  project_done: ['Finished the project', 'Finishing the project', 'outcome'],
};

const PLAIN: Readonly<Record<string, Wording>> = {
  project_read: ['Read the project', 'Reading the project'],
  project_guide: ['Read the lead guide', 'Reading the lead guide'],
  project_pause: ['Held the project', 'Holding the project'],
  project_resume: ['Resumed the project', 'Resuming the project'],
  thread_list: ['Checked agents', 'Checking agents'],
  todo_done: ['Closed to-do', 'Closing to-do'],
  note_remove: ['Removed note', 'Removing note'],
  memory_remove: ['Forgot', 'Forgetting'],
  session_list: ['Checked chats', 'Checking chats'],
  session_mark: ['Marked chats', 'Marking chats'],
  factory_usage: ['Checked usage', 'Checking usage'],
};

/** The thread or chat a call acts on, as the agent named it: an id or its prefix. */
export function conversationArgument(args: unknown): string {
  if (!args || typeof args !== 'object') return '';
  const { threadId, sessionId } = args as { threadId?: unknown; sessionId?: unknown };
  if (typeof threadId === 'string') return threadId;
  return typeof sessionId === 'string' ? sessionId : '';
}

/** Null for a tool this file has no wording for, which keeps the generic row. */
export function projectToolLabel(
  tool: string,
  args: unknown,
  conversationTitle: string,
): ToolCallLabel | null {
  const values: Record<string, unknown> = args && typeof args === 'object' ? { ...args } : {};
  const label = (wording: Wording, object: string): ToolCallLabel => ({
    verb: wording[0],
    liveVerb: wording[1],
    object,
    objectKind: object ? 'text' : 'none',
  });
  if (tool === 'project_brief') {
    const title = values.title;
    return label(
      ['Set the goal', 'Setting the goal'],
      typeof title === 'string' ? messagePreview(title) : '',
    );
  }
  if (tool === 'thread_approve') {
    const wording: Wording =
      values.decision === 'deny' ? ['Denied', 'Denying'] : ['Approved', 'Approving'];
    return label(wording, conversationTitle || 'an agent');
  }
  if (Object.hasOwn(ON_A_CONVERSATION, tool)) {
    const fallback = tool.startsWith('session_') ? 'a chat' : 'an agent';
    return label(ON_A_CONVERSATION[tool], conversationTitle || fallback);
  }
  if (Object.hasOwn(WITH_TEXT, tool)) {
    const [verb, liveVerb, argument] = WITH_TEXT[tool];
    const said = values[argument];
    return label([verb, liveVerb], typeof said === 'string' ? messagePreview(said) : '');
  }
  return Object.hasOwn(PLAIN, tool) ? label(PLAIN[tool], '') : null;
}

/** What a failed call said, without the JSON envelope the server wrapped it in. */
export function projectToolFailure(output: string | undefined): string | undefined {
  if (!output) return output;
  try {
    // A failure arrives as the server's JSON behind the harness's own prefix.
    const parsed: unknown = JSON.parse(output.slice(Math.max(0, output.indexOf('{'))));
    if (parsed && typeof parsed === 'object') {
      const { error, message } = parsed as { error?: unknown; message?: unknown };
      if (typeof error === 'string') return error;
      if (typeof message === 'string') return message;
    }
  } catch {
    // Plain text already reads as it should.
  }
  return output;
}
