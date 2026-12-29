import { PROVIDER_LABELS } from '../providers/providerIdentity';
import { Clock } from '@droidex/icons';
import { canonicalPrUrl, type ProjectView } from '@droidex/protocol';
import {
  PROJECT_WAKE_PREFIX,
  projectWakeNotices,
  shown,
  TIME_WAKE,
  WORKER_WAKE,
  type ChatNotice,
  type DescribeWake,
  type ProjectNotices,
} from '../../components/transcript/chatNoticeText';
import { AvatarSlot, ProjectAgentAvatar } from './ProjectAgentAvatar';
import { AgentsDetail } from './AgentsDetail';
import { AgentSteps } from './AgentSteps';
import { pullRequestChange, REPORTED, workerWake } from './leadConversation';
import { PullRequestWake, ReportCard, WorkerQuestion } from './WorkerNotices';
import { findTask, findWorker, leadAgent, namesIn, sidecarName, taskName } from './projectNames';
import { ProjectUpdate, ReplyOutputs } from './ProjectUpdate';
import { projectToolLabel } from './projectToolLabel';
import { projectSteps } from './projectSteps';

// Written by the sidecar's lead tools (leadTools.ts) into a worker's chat.
const FORWARDED = /^Forwarded from project chat \(user message [^)\r\n]+\):\n\n/;
const FROM_LEAD = 'From the lead:\n\n';
// A restarted worker's brief opens with the sidecar's word to it (leadTools.ts),
// which the user has no use for.
const CONTINUING = /^You are continuing T[1-9][^\n]*\n\n/;
const BRIEF = /^# T[1-9][0-9]*: [^\n]*\ngoal: /;
const BRIEF_HEADING = /^# T[1-9][0-9]*: /;
// A brief's goal line, to its first full stop.
const GOAL = /^goal: (.+?(?:[.!?](?=\s)|$))/m;
// The notes the sidecar sets on its own time wakes (ProjectRuntime.ts), in
// either naming (projectNames.ts): "T1: …" or "Add auth tests (T1): …".
const CONTINUES = /^(.+?): ([\s\S]*?)DROIDEX continues (.+) on (\S[^\n]*) then\.$/;
const RETRIES = /^(.+?): DROIDEX tries again to continue (.+) after its reset\.$/;
const LEAD_STOPPED = /^You stopped: ([\s\S]+?) Carry on from where you were\.$/;
// How a lead chat that takes over is first woken (ProjectService.ts), below the divider that names it.
const NEW_LEAD = "You are the Project's lead now";
// Match the harness and Droid profile labels written by leadTools.ts.
const LIMIT_RESET = new RegExp(
  `^(?:${Object.values(PROVIDER_LABELS).join('|')})(?: Alt(?: 2)?)? limit reset: ([\\s\\S]+)$`,
);
const WAITED = 'The user chose to wait for the reset.';
const WOKE = 'The lead woke at the time it set';
const RESET = 'The lead woke after a limit reset';
// How the sidecar heads a watched pull request's change (projectMessages.ts).
const PULL_REQUEST_WAKE = 'A pull request you watch changed';
const CLOCK = (
  <AvatarSlot>
    <Clock className="size-icon-sm" />
  </AvatarSlot>
);

/**
 * All a Project's transcript reads of it: its lead's harness, and each task's
 * and worker's name, face, state, pull request and changed files. Every row
 * reads the transcript, so it is rebuilt only when one of these changes, not
 * on each snapshot.
 */
export function projectTranscriptKey(project: ProjectView): string {
  return JSON.stringify([
    project.id,
    project.lead.provider,
    project.tasks.map((task) => [
      task.id,
      task.title,
      task.state,
      task.workers.map((worker) => [
        worker.id,
        worker.title,
        worker.harness,
        worker.state,
        worker.pullRequestUrl,
        worker.changedFiles,
      ]),
    ]),
  ]);
}

/** The Projects side of a transcript, naming the agents of this Project. */
export function projectTranscriptFor(project: ProjectView) {
  const lead = <ProjectAgentAvatar agent={leadAgent(project)} />;

  // A worker's report as a card and its question as a row the lead's answer
  // joins; a worker the Project no longer has is one line by its task's name.
  const describeReport = (body: string, wake: string | undefined): ChatNotice => {
    const said = workerWake(body);
    if (!said)
      return {
        lead: body.startsWith(NEW_LEAD)
          ? "Carries on from the Project's notes and plan"
          : 'A worker reported',
        body: '',
      };
    const worker = said.workerId ? findWorker(project, said.workerId)?.worker : undefined;
    const name = worker?.title ?? findTask(project, said.taskId)?.title ?? 'A worker';
    if (said.kind === 'report') {
      const lead = `${name} ${REPORTED.get(said.status) ?? 'reported'}`;
      if (!worker) return { lead, body: '' };
      return {
        lead,
        body: '',
        row: <ReportCard worker={worker} name={name} report={said} wake={wake} />,
      };
    }
    const lead = `${name} ${said.permission ? 'asked for permission' : 'asked the lead'}`;
    if (!worker) return { lead, body: '' };
    return {
      lead,
      body: '',
      row: <WorkerQuestion project={project} worker={worker} name={name} ask={said} />,
    };
  };

  // A note the sidecar set reads with names; the lead's own words follow its row,
  // and only a note of several lines opens onto the rest.
  const describeTime = (note: string): ChatNotice => {
    const notice = timeNotice(note);
    if (notice.body.includes('\n')) return { ...notice, mark: CLOCK };
    return { lead: notice.lead, body: '', preview: notice.body || undefined, mark: CLOCK };
  };
  const timeNotice = (note: string): ChatNotice => {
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
    const reset = LIMIT_RESET.exec(text);
    if (reset) return { lead: RESET, body: namesIn(project, reset[1]) };
    return { lead: WOKE, body: namesIn(project, text) };
  };

  const describePullRequest = (body: string): ChatNotice => {
    const change = pullRequestChange(body);
    if (!change) return { lead: 'A watched pull request changed', body: '' };
    const url = canonicalPrUrl(change.url);
    const worker = project.tasks
      .flatMap((task) => task.workers)
      .find((known) => known.pullRequestUrl && canonicalPrUrl(known.pullRequestUrl) === url);
    const note = change.note && namesIn(project, change.note);
    return {
      lead: `PR #${change.number} ${change.changes.map(({ said }) => said).join(' · ')}`,
      body: '',
      row: <PullRequestWake project={project} worker={worker} change={{ ...change, note }} />,
    };
  };

  const describeWake: DescribeWake = (head, body, wake) => {
    if (head === WORKER_WAKE) return describeReport(body, wake);
    if (head === TIME_WAKE) return describeTime(body);
    if (head === PULL_REQUEST_WAKE) return describePullRequest(body);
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
    AgentSteps,
    ReplyOutputs,
    taskName: (taskId: string) => taskName(project, taskId),
    namesIn: (text: string) => namesIn(project, text),
    Agents: function Agents({ result }: { result: Record<string, unknown> }) {
      return <AgentsDetail project={project} result={result} />;
    },
  };
}
