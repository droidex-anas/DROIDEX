import type { TranscriptEvent } from '@droidex/protocol';
import { isImagePath } from '../lib/localImage';
import { browserToolOf } from '../lib/browserTools';
import { isComputerUseTool } from '../lib/computerUseTool';
import { isSimulatorTool } from '../lib/simulatorTool';
import {
  describeToolCall,
  isImageGenerationTool,
  isListingTool,
  isScriptTool,
  isTodoTool,
  waitToolTarget,
  isWebSearchTool,
  toolArgString,
  toolMeta,
  type ToolCat,
} from '../lib/tools';
import type { FeedItem } from './chatFeed';

// The kind of work, never its command, pattern or path: those are one click
// away, in the open fold.
const STEP: Record<ToolCat, string> = {
  read: 'Reading files',
  create: 'Writing a file',
  edit: 'Editing files',
  exec: 'Running a command',
  search: 'Searching through files',
  web: 'Reading a web page',
  skill: 'Loading a skill',
  task: 'Starting a subagent',
  other: 'Using a tool',
};

// The latest call that is still out. Once every result is back the step is
// over, and the turn is working on what comes next.
function lastCall(item: FeedItem): TranscriptEvent | undefined {
  if (item.type === 'tools') {
    const answered = new Set(
      item.events.filter((e) => e.kind === 'tool_result').map((e) => e.toolUseId),
    );
    return item.events.findLast((e) => e.kind === 'tool_call' && !answered.has(e.toolUseId));
  }
  if (item.type === 'generated_images')
    return item.images.findLast((image) => !image.result)?.event;
  if (item.type === 'diffs') return item.changes.at(-1)?.event;
  return item.type === 'diff' ? item.event : undefined;
}

// What a running turn is doing, in plain words, read off the step its fold
// ends on. Undefined for a step that says no more than "Working".
export function liveStep(item: FeedItem): string | undefined {
  if (item.type === 'thinking') return 'Thinking';
  const event = lastCall(item);
  const name = event?.toolName;
  if (!name) return undefined;
  if (isTodoTool(name)) return 'Updating the plan';
  if (isWebSearchTool(name)) return 'Searching the web';
  if (isImageGenerationTool(name)) return 'Making an image';
  if (isScriptTool(name)) return 'Running a script';
  const target = waitToolTarget(name);
  if (target) {
    const work = target === 'script' ? 'a script' : target;
    const action = toolArgString(event.toolArgs, 'action');
    if (action === 'kill') return `Stopping ${work}`;
    if (action === 'status') return `Checking ${work}`;
    return `Waiting for ${work}`;
  }
  if (browserToolOf(name)) return 'Using the browser';
  if (isComputerUseTool(name)) return 'Using an app on your Mac';
  if (isSimulatorTool(name)) return 'Using the simulator';
  const { cat, detail } = toolMeta(name, event.toolArgs);
  if (cat === 'read' && !isListingTool(name) && isImagePath(detail)) return 'Viewing an image';
  // A connector's "create comment" writes no file: without a path, it is a tool.
  const namesFile = describeToolCall(name, event.toolArgs).objectKind === 'path';
  return STEP[(cat === 'create' || cat === 'edit') && !namesFile ? 'other' : cat];
}
