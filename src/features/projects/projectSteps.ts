import type { ProjectView, TranscriptEvent } from '@droidex/protocol';
import type { FeedItem } from '../../components/chatFeed';
import { isToolsStatus } from '../../components/transcript/chatNoticeText';
import type { ProjectSteps, QuietStep } from '../../components/transcript/projectTranscript';
import { droidexTool } from '../../lib/tools';
import { sidecarName, splitSubject } from './projectNames';
import { projectToolLabel } from './projectToolLabel';

// The sidecar's Project tool errors (leadTools.ts, ProjectService.ts,
// ProjectRuntime.ts) the user can act on or should know, as they would say
// them. An empty sentence leaves the step's own words: a malformed argument
// is the model's to fix, not the user's.
const KNOWN: [RegExp, string][] = [
  [/Git repository/i, 'this Project has no Git repository yet'],
  [/no PLAN\.md yet|is not in PLAN\.md/, 'the plan does not have that task yet'],
  [/gh is not signed in/, 'GitHub is not signed in on this Mac'],
  [/has no pull request yet/, 'there is no pull request yet'],
  [/has no branch yet/, 'the task has not started yet'],
  [/done\. Add a new task/, 'that task is already done'],
  [/No worker has worked on/, 'no worker has worked on it yet'],
  [/still has active worker|Only a paused worker can restart/, 'a worker is still on it'],
  [/is waiting on (?:you|your question)/, 'it is waiting on your answer'],
  [/has no running worker/, 'no worker is running on it'],
  [/has no HANDOFF\.md yet/, 'its worker has not handed off yet'],
  [/is not on T\d+\. Check list_agents/, 'that worker is not on this task'],
  [
    /changed\. (?:Check list_agents|Read the plan)|changed since version|PLAN\.md already exists/,
    'the plan changed meanwhile',
  ],
  [/Retry after storage recovers/, 'the Project could not save its files'],
  [/lead (?:session )?(?:is no longer active|was replaced)/, 'a newer lead took over'],
  [/The Library is unavailable/, 'the Library is unavailable'],
  [/^(?:Use|Give|Write) |; give /, ''],
];

// What a tool's error carries before its words: the transport's prefix and the
// argument it blames ("tasks.0.id: ").
const PREFIX = /^(?:MCP error -?\d+: )?(?:Error: )?(?:[\w.]+: )?/;

/* How a Project chat shows its steps: a model's attempts that a later retry
   got past are noise, loading its own tools is plumbing, and a failure that
   stood is one plain sentence, never a schema path or a red block. */
export function projectSteps(project: ProjectView): ProjectSteps {
  const hiddenSteps: ProjectSteps['hiddenSteps'] = (events, resultByCall, live) => {
    const calls = events.filter((event) => event.kind === 'tool_call');
    const order = new Map(events.map((event, index) => [event, index]));
    const hidden = new Set<TranscriptEvent>();
    calls.forEach((call, index) => {
      if (toolLoad(call)?.onlyProject) hidden.add(call);
      const failure = resultByCall.get(call);
      const action = retryOf(call);
      if (!failure?.isError || action === undefined) return;
      const answered = order.get(failure) ?? Infinity;
      const retried = calls.slice(index + 1).some((later) => {
        if (retryOf(later) !== action || (order.get(later) ?? -1) < answered) return false;
        const result = resultByCall.get(later);
        return result ? !result.isError && !result.interrupted : live;
      });
      if (retried) hidden.add(call);
    });
    return hidden;
  };
  // Whether a run of tool events leaves nothing on screen once hidden steps are left out.
  const hidesAll = (events: readonly TranscriptEvent[]) => {
    const results = new Map(
      events.flatMap((event) => (event.kind === 'tool_result' ? [[event.toolUseId, event]] : [])),
    );
    const calls = events.filter((event) => event.kind === 'tool_call');
    const resultByCall = new Map(
      calls.flatMap((call) => {
        const result = results.get(call.toolUseId);
        return result ? [[call, result]] : [];
      }),
    );
    const hidden = hiddenSteps(events, resultByCall, false);
    return (
      calls.length > 0 &&
      events.every((event) => event.kind === 'tool_call' || event.kind === 'tool_result') &&
      calls.every((call) => hidden.has(call))
    );
  };
  // A settled fold's step that leaves nothing on screen.
  const emptyStep = (item: FeedItem): boolean => {
    if (item.type === 'status') return isToolsStatus(item.event.text ?? '');
    if (item.type === 'tools') return hidesAll(item.events);
    return item.type === 'thinking' && !item.event.text?.trim() && (item.durationMs ?? 0) < 1000;
  };
  return {
    hiddenSteps,
    hidesItem: (item) => {
      if (item.type === 'status') return isToolsStatus(item.event.text ?? '');
      return item.type === 'worked' && item.runningSince == null && item.items.every(emptyStep);
    },
    quietStep: (call, output, failed) => {
      const load = toolLoad(call);
      if (load) return { said: `Loaded ${String(load.count)} tools` };
      // Reading the team's files is a look-up: its line says it, with nothing to open.
      if (!failed && droidexTool(call.toolName)?.tool === 'read_team') {
        const { verb, object } = projectToolLabel(project)('read_team', argsOf(call), { output });
        return { said: [verb, object].filter(Boolean).join(' ') };
      }
      return failed ? failure(project, call, output) : undefined;
    },
  };
}

/** Whose retry a Project tool call is: the same tool on the same task and worker, whatever else it fixed. */
function retryOf(call: TranscriptEvent): string | undefined {
  const tool = droidexTool(call.toolName);
  if (tool?.family !== 'project') return undefined;
  const { task, worker } = argsOf(call);
  return [tool.tool, task, worker].filter((part) => typeof part === 'string').join(' ');
}

/** A tool-loading call (`select:a,b`): how many tools it loads, and whether all are the Project's. */
function toolLoad(call: TranscriptEvent): { count: number; onlyProject: boolean } | undefined {
  const query = argsOf(call).query;
  const names = typeof query === 'string' ? /^select:(.+)$/i.exec(query.trim())?.[1] : undefined;
  if (!names) return undefined;
  const tools = names.split(',').filter((name) => name.trim());
  return {
    count: tools.length,
    onlyProject: tools.every((name) => droidexTool(name.trim())?.family === 'project'),
  };
}

/** "Couldn't start Verify greeting", "this Project has no Git repository yet"; undefined for other tools. */
function failure(
  project: ProjectView,
  call: TranscriptEvent,
  output: string,
): QuietStep | undefined {
  const tool = droidexTool(call.toolName);
  if (tool?.family !== 'project') return undefined;
  const { verb, object } = projectToolLabel(project)(tool.tool, argsOf(call), {
    output,
    failed: true,
  });
  const said = [verb.replace(/^Didn't /, "Couldn't "), object].filter(Boolean).join(' ');
  return { said, why: failureReason(project, call, output) };
}

function failureReason(project: ProjectView, call: TranscriptEvent, output: string): string {
  const message = (output.trim().split('\n')[0] ?? '').replace(PREFIX, '');
  const known = KNOWN.find(([pattern]) => pattern.test(message));
  if (known) return known[1];
  const words = withoutToolHints(message).replace(/\.$/, '');
  // Only the agent that opens the error is named; the rest is as the sidecar wrote it.
  const opening = splitSubject(words);
  if (!opening) return words;
  const name = sidecarName(project, opening.subject) ?? opening.subject;
  const { task } = argsOf(call);
  const same = typeof task === 'string' && name === sidecarName(project, task);
  return `${same ? 'it' : name} ${opening.rest}`;
}

/** The error's sentences before the first that tells the model which Project tool to call next. */
function withoutToolHints(message: string): string {
  const sentences = message.split(/(?<=[.!?])\s+/);
  const hint = sentences.findIndex((sentence) =>
    sentence
      .match(/\b[a-z]+(?:_[a-z]+)+\b/g)
      ?.some((word) => droidexTool(`droidex-project_${word}`)?.family === 'project'),
  );
  return (hint < 0 ? sentences : sentences.slice(0, hint)).join(' ');
}

function argsOf(call: TranscriptEvent): Record<string, unknown> {
  return call.toolArgs && typeof call.toolArgs === 'object'
    ? (call.toolArgs as Record<string, unknown>)
    : {};
}
