import type { TranscriptEvent } from '@droidex/protocol';
import { pathFileName } from '../lib/pathDisplay';
import { describeToolCall, isListingTool, isTodoTool } from '../lib/tools';
import type { FeedItem, LiveStep } from './chatFeed';

function lastCall(item: FeedItem): TranscriptEvent | undefined {
  if (item.type === 'tools') return item.events.findLast((e) => e.kind === 'tool_call');
  if (item.type === 'diffs') return item.changes.at(-1)?.event;
  return item.type === 'diff' ? item.event : undefined;
}

// What a running turn is doing, read off the step its fold ends on:
// "Thinking", "Running npm test", "Editing Sidebar.tsx". Undefined for a step
// that says no more than "Working", which a directory listing is.
export function liveStep(item: FeedItem): LiveStep | undefined {
  if (item.type === 'thinking') return { verb: 'Thinking', object: '' };
  const event = lastCall(item);
  if (!event || isListingTool(event.toolName)) return undefined;
  if (isTodoTool(event.toolName)) return { verb: 'Updating the plan', object: '' };
  const call = describeToolCall(event.toolName, event.toolArgs);
  // One line has room for the file's name, not its path.
  const object = call.objectKind === 'path' ? pathFileName(call.object) : call.object;
  return { verb: call.liveVerb, object };
}
