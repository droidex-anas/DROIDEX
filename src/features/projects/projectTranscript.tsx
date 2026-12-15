import type { ProjectView } from '@droidex/protocol';
import {
  PROJECT_WAKE_PREFIX,
  projectWakeNotices,
  shown,
  TIME_WAKE,
  WORKER_WAKE,
  type ChatNotice,
  type ProjectNotices,
} from '../../components/transcript/chatNoticeText';
import { ProjectAgentAvatar } from './ProjectAgentAvatar';
import { AgentsDetail } from './AgentsDetail';
import {
  findTask,
  findWorker,
  leadAgent,
  sidecarName,
  taskName,
  workerAgent,
} from './projectNames';
import { ProjectUpdate, ReplyOutputs } from './ProjectUpdate';
import { projectToolLabel } from './projectToolLabel';
import { projectSteps } from './projectSteps';

// Written by the sidecar's lead tools (leadTools.ts) into a worker's chat.
const FORWARDED = /^Forwarded from project chat \(user message [^)\r\n]+\):\n\n/;
const FROM_LEAD = 'From the lead:\n\n';
// A restarted worker's brief opens with the sidecar's word to it (leadTools.ts),
// which the user has no use for.
const CONTINUING = /^You are continuing T[1-9][^\n]*\n\n/;
const BRIEF = /^# T[1-9][0-9]?: [^\n]*\ngoal: /;
const BRIEF_HEADING = /^# T[1-9][0-9]?: /;
// A brief's goal line, to its first full stop.
const GOAL = /^goal: (.+?(?:[.!?](?=\s)|$))/m;
// A report's status (formats.ts HANDOFF_STATUSES) as what the worker did.
const REPORTED = new Map([
  ['done', 'finished'],
  ['blocked', 'is blocked'],
  ['needs input', 'needs a decision'],
  ['stopped', 'stopped'],
  ['working', 'sent an update'],
]);
// The notes the sidecar sets on its own time wakes (ProjectRuntime.ts), in
// either naming (projectNames.ts): "T1: …" or "Add auth tests (T1): …".
const CONTINUES = /^(.+?): ([\s\S]*?)DROIDEX continues (.+) on (\S[^\n]*) then\.$/;
const RETRIES = /^(.+?): DROIDEX tries again to continue (.+) after its reset\.$/;
const LEAD_STOPPED = /^You stopped: ([\s\S]+?) Carry on from where you were\.$/;
const WAITED = 'The user chose to wait for the reset.';
const WOKE = 'The lead woke at the time it set';
const RESET = 'The lead woke after a limit reset';

// How a worker's report, question or request opens in the lead's wake
// (ProjectService.report, workerTools.ask, ProjectRuntime.wakeForWorkerPrompt);
// older chats name only the task.
const WORKER_LINE =
  /^(T[1-9][0-9]?)(?: \((W[1-9][0-9]*)[^)]*\))? (?:reported ([a-z ]+?):|(?:choice|blocker) \(request |is asking (for permission|a question) \()/;

/**
 * All a Project's transcript reads of it: its lead's harness, and each task's
 * and worker's name, face and state. Every row reads the transcript, so it is
 * rebuilt only when one of these changes, not on each snapshot.
 */
export function projectTranscriptKey(project: ProjectView): string {
  return JSON.stringify([
    project.id,
    project.lead.provider,
    project.tasks.map((task) => [
      task.id,
      task.title,
      task.state,
      task.workers.map((worker) => [worker.id, worker.title, worker.harness, worker.state]),
    ]),
  ]);
}

/** The Projects side of a transcript, naming the agents of this Project. */
export function projectTranscriptFor(project: ProjectView) {
  const lead = <ProjectAgentAvatar agent={leadAgent(project)} />;

  // A worker's report or request as one line, led by the worker's face.
  const describeReport = (report: string): ChatNotice => {
    const line = WORKER_LINE.exec(report);
    if (!line) return { lead: 'A worker reported', body: '' };
    const [, taskId, workerId, status, asking] = line;
    const worker = workerId ? findWorker(project, workerId)?.worker : undefined;
    const name = worker?.title ?? findTask(project, taskId)?.title ?? 'A worker';
    let said = `${name} asked the lead`;
    if (status) said = `${name} ${REPORTED.get(status) ?? 'reported'}`;
    else if (asking) said = `${name} is asking ${asking}`;
    return {
      lead: said,
      body: '',
      ...(worker && { mark: <ProjectAgentAvatar agent={workerAgent(worker)} /> }),
    };
  };

  // A note the sidecar set reads with names; one it did not, or cannot be read, is only a label.
  const describeTime = (note: string): ChatNotice => {
    const text = note.trim();
    const continues = CONTINUES.exec(text);
    if (continues) {
      const [, task, summary, worker, harness] = continues;
      const named = [sidecarName(project, task), sidecarName(project, worker)];
      if (named[0] && named[1])
        return {
          lead: RESET,
          body: `${named[0]}: ${summary}DROIDEX continues ${named[1]} on ${harness} then.`,
        };
    }
    const retries = RETRIES.exec(text);
    if (retries) {
      const named = [sidecarName(project, retries[1]), sidecarName(project, retries[2])];
      if (named[0] && named[1])
        return {
          lead: RESET,
          body: `${named[0]}: DROIDEX tries again to continue ${named[1]} after its reset.`,
        };
    }
    const stopped = LEAD_STOPPED.exec(text);
    if (stopped) return { lead: RESET, body: `The lead stopped: ${stopped[1]}` };
    if (text.startsWith(WAITED)) return { lead: RESET, body: WAITED };
    return { lead: WOKE, body: '' };
  };

  const describeWake = (head: string, body: string): ChatNotice => {
    if (head === WORKER_WAKE) return describeReport(body);
    if (head === TIME_WAKE) return describeTime(body);
    return { lead: head, body };
  };

  const notices: ProjectNotices = (text) => {
    const forwarded = FORWARDED.exec(text);
    if (forwarded)
      return shown([
        {
          lead: 'Forwarded from project chat',
          body: text.slice(forwarded[0].length),
          from: 'user',
        },
      ]);
    if (text.startsWith(FROM_LEAD))
      return shown([
        { lead: 'From the lead', mark: lead, body: text.slice(FROM_LEAD.length), from: 'agent' },
      ]);
    const brief = text.trim().replace(CONTINUING, '');
    if (BRIEF.test(brief))
      return [
        {
          lead: 'Brief from the lead',
          mark: lead,
          // Only the heading is the sidecar's: its task id goes, the title stays.
          body: brief.replace(BRIEF_HEADING, '# '),
          // The goal's first sentence, not the title and label above it.
          preview: GOAL.exec(brief)?.[1],
          from: 'agent',
        },
      ];
    if (text.startsWith(PROJECT_WAKE_PREFIX)) return projectWakeNotices(text, describeWake);
    return undefined;
  };

  return {
    labelTool: projectToolLabel(project),
    ...projectSteps(project),
    notices,
    Update: ProjectUpdate,
    ReplyOutputs,
    taskName: (taskId: string) => taskName(project, taskId),
    Agents: function Agents({ result }: { result: Record<string, unknown> }) {
      return <AgentsDetail project={project} result={result} />;
    },
  };
}
