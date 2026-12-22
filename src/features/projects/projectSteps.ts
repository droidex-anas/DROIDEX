import type { ProjectView, TranscriptEvent } from '@droidex/protocol';
import type { FeedItem } from '../../components/chatFeed';
import { isToolsStatus } from '../../components/transcript/chatNoticeText';
import type { ProjectSteps, QuietStep } from '../../components/transcript/projectTranscript';
import { correlateResults } from '../../components/transcript/rows';
import { splitScriptSteps } from '../../components/transcript/scriptCard';
import { droidexTool, loadedTool, selectedToolsOf } from '../../lib/tools';
import { argsOf } from './leadConversation';
import { sidecarName, splitSubject } from './projectNames';
import { projectToolLabel } from './projectToolLabel';

// The sidecar's Project tool errors (leadTools.ts, ProjectService.ts,
// ProjectRuntime.ts) the user can act on or should know, as they would say
// them. An empty sentence leaves the step's own words: a malformed argument
// is the model's to fix, not the user's.
const KNOWN: [RegExp, string][] = [
  [/Git repository/i, 'this Project has no Git repository yet'],
  [/no PLAN\.md yet/, 'there is no plan yet'],
  [/is not in PLAN\.md/, 'the plan does not have that task yet'],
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
  const visibleEvents: ProjectSteps['visibleEvents'] = (events, live) => {
    const { resultByCall } = correlateResults(events);
    const calls = events.filter((event) => event.kind === 'tool_call');
    const order = new Map(events.map((event, index) => [event, index]));
    const hidden = new Set<TranscriptEvent>();
    calls.forEach((call, index) => {
      const result = resultByCall.get(call);
      const tools = selectedToolsOf(call.toolName, call.toolArgs);
      if (
        result &&
        !result.isError &&
        !result.interrupted &&
        tools.length &&
        tools.every(isProjectTool)
      ) {
        hidden.add(call);
        hidden.add(result);
      }
      if (!result?.isError) return;
      const action = retryOf(call);
      if (action === undefined) return;
      const answered = order.get(result) ?? Infinity;
      const retried = calls.slice(index + 1).some((later) => {
        if (retryOf(later) !== action || (order.get(later) ?? -1) < answered) return false;
        const result = resultByCall.get(later);
        return result ? !result.isError && !result.interrupted : live && action !== 'notify_user';
      });
      if (retried) {
        hidden.add(call);
        hidden.add(result);
      }
    });
    // A script that ended on a refused call is one of those attempts too, once
    // every call it was refused was retried.
    for (const [script, steps] of hidden.size ? splitScriptSteps(events).stepsOf : []) {
      const result = resultByCall.get(script);
      const refusals = steps.flatMap((step) => (step.result?.isError ? [step.result] : []));
      if (
        result?.isError &&
        refusals.some((refusal) => endedOn(result, refusal)) &&
        refusals.every((refusal) => hidden.has(refusal))
      ) {
        hidden.add(script);
        hidden.add(result);
      }
    }
    return hidden.size ? events.filter((event) => !hidden.has(event)) : events;
  };
  // A settled fold's step that leaves nothing on screen.
  const emptyStep = (item: FeedItem): boolean => {
    if (item.type === 'status') return isToolsStatus(item.event.text ?? '');
    if (item.type === 'tools') return visibleEvents(item.events, false).length === 0;
    return item.type === 'thinking' && !item.event.text?.trim() && (item.durationMs ?? 0) < 1000;
  };
  return {
    visibleEvents,
    isStepRun,
    splitSteps: (turn) => {
      const toolEvents = turn.flatMap((item) => (item.type === 'tools' ? item.events : []));
      // A retry often comes after a thought, so in another tool run than the failure.
      const visible = new Set(visibleEvents(toolEvents, false));
      return turn.flatMap((item) =>
        item.type === 'tools' && item.events.some((event) => isAgentStep(event) || event.isError)
          ? splitToolRun(
              item,
              item.events.filter((event) => visible.has(event)),
            )
          : [item],
      );
    },
    hidesItem: (item) => {
      if (item.type === 'status') return isToolsStatus(item.event.text ?? '');
      return item.type === 'worked' && item.runningSince == null && item.items.every(emptyStep);
    },
    quietStep: (call, output, failed) => {
      const tools = selectedToolsOf(call.toolName, call.toolArgs);
      if (tools.length) {
        const otherTools = tools.filter((name) => !isProjectTool(name));
        if (failed)
          return {
            said: otherTools.length ? "Couldn't load the tools" : "Couldn't load the Project tools",
          };
        if (otherTools.length > 0 && otherTools.length < tools.length)
          return { said: `Loaded ${otherTools.map((name) => loadedTool(name).name).join(', ')}` };
      }
      if (failed) return failure(project, call, output);
      // Reading the team's files is a look-up: its line says it, with nothing to open.
      if (droidexTool(call.toolName)?.tool === 'read_team') {
        const { verb, object } = projectToolLabel(project)('read_team', argsOf(call), { output });
        return { said: [verb, object].filter(Boolean).join(' ') };
      }
      return undefined;
    },
  };
}

// What a Project lead does with its workers rather than looks up: starting one,
// writing to it, answering it, stopping it, marking its task done.
const AGENT_STEPS = new Set([
  'start_agent',
  'message_agent',
  'answer_agent',
  'interrupt_agent',
  'resolve_task',
]);

function isAgentStep(event: TranscriptEvent): boolean {
  if (event.kind !== 'tool_call') return false;
  const tool = droidexTool(event.toolName);
  return tool?.family === 'project' && AGENT_STEPS.has(tool.tool);
}

function isStepRun(events: readonly TranscriptEvent[]): boolean {
  return (
    events.some(isAgentStep) &&
    events.every((event) => event.kind === 'tool_result' || isAgentStep(event))
  );
}

// A lead's steps with its workers are its conversation with them, so they
// leave the run of look-ups they were made in, in order, each call with its
// own result. Consecutive steps stay one run.
function splitToolRun(item: FeedItem & { type: 'tools' }, events: TranscriptEvent[]): FeedItem[] {
  const { resultByCall } = correlateResults(events);
  const placed = new Set(resultByCall.values());
  const runs: { step: boolean; events: TranscriptEvent[] }[] = [];
  for (const event of events) {
    if (placed.has(event)) continue;
    const step = isAgentStep(event);
    const result = resultByCall.get(event);
    const pair = result ? [event, result] : [event];
    const last = runs.at(-1);
    if (last?.step === step) last.events.push(...pair);
    else runs.push({ step, events: pair });
  }
  return runs.map((run, index) => ({
    type: 'tools',
    key: index === 0 ? item.key : `${item.key}:${run.events[0].id}`,
    events: run.events,
  }));
}

/** Whether a script's own error, the JSON its output closes with, is this call's error. */
function endedOn(script: TranscriptEvent, refusal: TranscriptEvent): boolean {
  const error = JSON.stringify(`: ${refusal.text ?? ''}`).slice(1);
  return script.text?.endsWith(`${error}}`) ?? false;
}

/**
 * Retries target the same task, worker and named subject. A new worker has no ID
 * yet, so its title names it, or its role when it has none.
 */
function retryOf(call: TranscriptEvent): string | undefined {
  const tool = droidexTool(call.toolName);
  if (tool?.family !== 'project') return undefined;
  if (tool.tool === 'update_plan' || tool.tool === 'notify_user') return tool.tool;
  const { task, worker, role, review_of: reviewOf, title, name, path } = argsOf(call);
  const review = typeof reviewOf === 'string' ? `review of ${reviewOf}` : undefined;
  const who = worker ?? title ?? review ?? role;
  return JSON.stringify(
    [tool.tool, task, who, name, path].map((part) =>
      typeof part === 'string' ? part.trim() || null : null,
    ),
  );
}

function isProjectTool(name: string): boolean {
  return droidexTool(name)?.family === 'project';
}

/** "Couldn't start Verify greeting", "this Project has no Git repository yet"; undefined for other tools. */
function failure(
  project: ProjectView,
  call: TranscriptEvent,
  output: string,
): QuietStep | undefined {
  const tool = droidexTool(call.toolName);
  if (tool?.family !== 'project') return undefined;
  if (tool.tool === 'notify_user')
    return { said: "Didn't post an update", why: failureReason(project, call, output) };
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
      ?.some((word) => droidexTool(`droidex-project___${word}`)?.family === 'project'),
  );
  return (hint < 0 ? sentences : sentences.slice(0, hint)).join(' ');
}
