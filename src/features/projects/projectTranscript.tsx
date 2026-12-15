import type { ProjectView } from '@droidex/protocol';
import {
  PROJECT_WAKE_PREFIX,
  projectWakeNotices,
  shown,
  type ChatNotice,
  type ProjectNotices,
} from '../../components/transcript/chatNoticeText';
import { ProjectAgentAvatar } from './ProjectAgentAvatar';
import { findTask, findWorker, leadAgent, plainWords, workerAgent } from './projectNames';
import { ProjectUpdate, ReplyOutputs } from './ProjectUpdate';
import { projectToolLabel } from './projectToolLabel';
import { projectSteps } from './projectSteps';

// Written by the sidecar's lead tools (leadTools.ts) into a worker's chat.
const FORWARDED = /^Forwarded from project chat \(user message [^)\r\n]+\):\n\n/;
const FROM_LEAD = 'From the lead:\n\n';
const BRIEF = /^(?:You are continuing T[1-9][0-9]?\. [^\n]*\n\n)?# T[1-9][0-9]?: [^\n]*\ngoal: /;
const BRIEF_HEADING = /^# T[1-9][0-9]?: /m;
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
// How a worker's report, question or request opens in the lead's wake
// (ProjectService.report, workerTools.ask, ProjectRuntime.wakeForWorkerPrompt);
// older chats name only the task.
const WORKER_LINE =
  /^(T[1-9][0-9]?)(?: \((W[1-9][0-9]*)[^)]*\))? (?:reported ([a-z ]+?):|(?:choice|blocker) \(request |is asking (for permission|a question) \()/;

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

  const goal = (brief: string) => {
    const sentence = GOAL.exec(brief)?.[1];
    return sentence && plainWords(project, sentence);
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
    if (BRIEF.test(text))
      return [
        {
          lead: 'Brief from the lead',
          mark: lead,
          body: plainWords(project, text.trim().replace(BRIEF_HEADING, '# ')),
          // The goal's first sentence, not the title and label above it.
          preview: goal(text),
          from: 'agent',
        },
      ];
    if (text.startsWith(PROJECT_WAKE_PREFIX)) return projectWakeNotices(text, describeReport);
    return undefined;
  };

  return {
    labelTool: projectToolLabel(project),
    ...projectSteps(project),
    notices,
    Update: ProjectUpdate,
    ReplyOutputs,
  };
}
