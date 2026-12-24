import type { TranscriptEvent } from '@droidex/protocol';
import { isChildSessionTool, isTodoTool } from './tools';
import { extractFileChange } from './diff';

// The explicit content taxonomy the transcript renderer is driven by. Classifying
// every event up front (instead of re-deriving from kind/tool-name heuristics at
// render time) is what lets the feed guarantee its invariants: chat content is
// never folded into activity and internal orchestration never poses as chat.
export type ContentType =
  | 'user'
  | 'assistant_chat'
  | 'thought'
  | 'tool_activity'
  | 'file_edit'
  | 'plan_update'
  | 'compaction'
  | 'child_session_event'
  | 'error'
  | 'status';

export function classifyEvent(ev: TranscriptEvent): ContentType {
  if (ev.author === 'user') return 'user';
  // A failed tool result or explicit error surfaces regardless of tool family.
  if (ev.kind === 'error' || ev.isError) return 'error';
  switch (ev.kind) {
    case 'text':
      return 'assistant_chat';
    case 'thinking':
      return 'thought';
    case 'compaction':
      return 'compaction';
    case 'status':
      return 'status';
    case 'tool_call':
    case 'tool_result':
      if (isChildSessionTool(ev.toolName, ev.toolArgs)) return 'child_session_event';
      if (isTodoTool(ev.toolName)) return 'plan_update';
      if (ev.kind === 'tool_call' && extractFileChange(ev.toolName, ev.toolArgs))
        return 'file_edit';
      return 'tool_activity';
    default:
      return 'status';
  }
}

// A chat opens from a prompt on. A call still running when that prompt came in
// answers after it, while the call itself sits in an earlier turn that is not
// loaded. Its output says nothing on its own, and joins it once that turn loads.
export function needsItsCall(event: TranscriptEvent): boolean {
  return event.kind === 'tool_result' && Boolean(event.toolUseId) && !event.isError;
}
