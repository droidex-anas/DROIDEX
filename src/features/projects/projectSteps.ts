import type { ProjectView, TranscriptEvent } from '@droidex/protocol';
import type { ProjectSteps } from '../../components/transcript/projectTranscript';
import { droidexTool } from '../../lib/tools';
import { plainWords } from './projectNames';
import { projectToolLabel } from './projectToolLabel';

// The sidecar's Project tool errors (leadTools.ts, ProjectRuntime.ts) the user
// can act on or should know, as they would say them.
const KNOWN: [RegExp, string][] = [
  [/Git repository/i, 'this Project has no Git repository yet'],
  [/no PLAN\.md yet|is not in PLAN\.md/, 'the plan does not have that task yet'],
  [/gh is not signed in/, 'GitHub is not signed in on this Mac'],
  [/has no pull request yet/, 'there is no pull request yet'],
  [/has no branch yet/, 'the task has not started yet'],
  [/is done\. Add a new task/, 'that task is already done'],
  [/Retry after storage recovers/, 'the Project could not save its files'],
  [/lead (?:session )?(?:is no longer active|was replaced)/, 'a newer lead took over'],
  [/The Library is unavailable/, 'the Library is unavailable'],
];

// What a tool's error carries before its words: the transport's prefix and the
// argument it blames ("tasks.0.id: ").
const PREFIX = /^(?:MCP error -?\d+: )?(?:Error: )?(?:[\w.]+: )?/;

/* How a Project chat shows its steps: a model's attempts that a later retry
   got past are noise, loading its own tools is plumbing, and a failure that
   stood is one plain sentence, never a schema path or a red block. */
export function projectSteps(project: ProjectView): ProjectSteps {
  return {
    hiddenSteps: (events, resultByCall, live) => {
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
    },
    quietStep: (call, output, failed) => {
      const load = toolLoad(call);
      if (load) return `Loaded ${String(load.count)} tools`;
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

/** "Couldn't start Verify greeting: this Project has no Git repository yet"; undefined for other tools. */
function failure(project: ProjectView, call: TranscriptEvent, output: string): string | undefined {
  const tool = droidexTool(call.toolName);
  if (tool?.family !== 'project') return undefined;
  const { verb, object } = projectToolLabel(project)(tool.tool, argsOf(call), {
    output,
    failed: true,
  });
  const did = [verb.replace(/^Didn't /, "Couldn't "), object].filter(Boolean).join(' ');
  const reason = failureReason(project, output);
  return reason ? `${did}: ${reason}` : did;
}

function failureReason(project: ProjectView, output: string): string {
  const message = output.trim().split('\n')[0] ?? '';
  const known = KNOWN.find(([pattern]) => pattern.test(message));
  if (known) return known[1];
  return plainWords(project, message.replace(PREFIX, '')).replace(/\.$/, '');
}

function argsOf(call: TranscriptEvent): Record<string, unknown> {
  return call.toolArgs && typeof call.toolArgs === 'object'
    ? (call.toolArgs as Record<string, unknown>)
    : {};
}
