import { Fragment, useContext, useState } from 'react';
import { Check, GitPullRequest } from '@droidex/icons';
import type { ProjectView, ProjectWorkerView } from '@droidex/protocol';
import { MessageBody } from '../../components/MessageBody';
import { Caret, openLink } from '../../components/transcript/primitives';
import { firstLine } from '../../lib/firstLine';
import {
  RowBody,
  RowButton,
  RowLine,
  RowObject,
  RowToggle,
  RowVerb,
  ToolPanel,
} from '../../components/transcript/row';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { CurrentProject } from './currentProject';
import {
  answerWords,
  argsOf,
  LeadThread,
  REPORTED,
  type PullRequestChange,
  type WorkerWake,
} from './leadConversation';
import { AvatarSlot, ProjectAgentAvatar } from './ProjectAgentAvatar';
import { leadAgent, workerAgent } from './projectNames';
import { FilesChip, PullRequestChip, PullRequestHover, useWorkerPullRequest } from './TaskBadges';

type Question = Extract<WorkerWake, { kind: 'question' }>;
type Report = Extract<WorkerWake, { kind: 'report' }>;

// Only what waits on someone takes the warning tone.
const WAITS = new Set(['blocked', 'needs input']);
// The status line the sidecar opens a report with (formats.ts renderReport), which the card already says.
const BARE_STATUS = /^T[1-9][0-9]* (?:done|blocked|needs input|stopped|working)\b[:.]?\s*/;

/* A worker's question and the lead's answer, as one pair: the question on
   the worker's line, the answer nested under it on the lead's. Opening it
   shows the whole question, its options with the one chosen marked, and the
   lead's words. Unanswered, the question stands alone, or says the lead put
   it to the user. */
export function WorkerQuestion({
  project,
  worker,
  name,
  ask,
}: {
  project: ProjectView;
  worker: ProjectWorkerView;
  name: string;
  ask: Question;
}) {
  const [open, setOpen] = useState(false);
  const thread = useContext(LeadThread);
  const answer = thread?.conversation.answers.get(ask.requestId);
  // An answer that never came back, from a turn that has ended, did not happen.
  const answering = answer !== undefined && !answer.result && thread?.live === true;
  const args = answer && (answer.result || answering) ? argsOf(answer.call) : undefined;
  const question = firstLine(ask.question);
  return (
    <div>
      <RowToggle
        open={open}
        onToggle={() => {
          setOpen((current) => !current);
        }}
      >
        <ProjectAgentAvatar agent={workerAgent(worker)} />
        <RowVerb>{`${name} ${ask.permission ? 'asked for permission:' : 'asked:'}`}</RowVerb>
        <RowObject title={question}>{question}</RowObject>
        <Caret open={open} />
      </RowToggle>
      <div className="mt-1.5 pl-6 empty:hidden">
        <LeadReply project={project} ask={ask} args={args} answering={answering} />
      </div>
      <RowBody open={open} under="avatar">
        <QuestionDetail ask={ask} args={args} />
      </RowBody>
    </div>
  );
}

/* The lead's line under a question: its answer, the answer on its way, or
   that it put the question to the user, which leads to where it waits. */
function LeadReply({
  project,
  ask,
  args,
  answering,
}: {
  project: ProjectView;
  ask: Question;
  args: Record<string, unknown> | undefined;
  answering: boolean;
}) {
  const thread = useContext(LeadThread);
  // The snapshot the rows were named from is not kept current with what waits.
  const current = useContext(CurrentProject) ?? project;
  const lead = <ProjectAgentAvatar agent={leadAgent(project)} />;
  if (args) {
    const words = answerWords(args);
    return (
      <RowLine>
        {lead}
        <RowVerb live={answering}>{answering ? 'Lead is answering' : answeredVerb(args)}</RowVerb>
        {!answering && words && <RowObject title={words}>{firstLine(words)}</RowObject>}
      </RowLine>
    );
  }
  const passed = thread?.conversation.passed.get(ask.requestId);
  if (!passed) return null;
  if (thread && current.waiting.some((item) => item.id === passed))
    return (
      <RowButton onClick={thread.showWaiting}>
        {lead}
        <RowVerb>Lead asked you</RowVerb>
        <RowObject className="group-hover:text-secondary">· Answer it below</RowObject>
      </RowButton>
    );
  return (
    <RowLine>
      {lead}
      <RowVerb>Lead asked you</RowVerb>
    </RowLine>
  );
}

/** The whole question, its options with the lead's choice marked, and the lead's own words. */
function QuestionDetail({
  ask,
  args,
}: {
  ask: Question;
  args: Record<string, unknown> | undefined;
}) {
  const chosen = typeof args?.option === 'string' ? args.option : undefined;
  const words = typeof args?.text === 'string' ? args.text : '';
  return (
    <ToolPanel tone="quiet" className="flex flex-col gap-2">
      <p className="whitespace-pre-wrap text-body text-primary">{ask.question}</p>
      {ask.options.length > 0 && (
        <ul className="flex flex-col gap-1">
          {ask.options.map((option) => (
            <li
              key={option}
              className={`flex items-center gap-1.5 text-body ${option === chosen ? 'text-secondary' : 'text-muted'}`}
            >
              <Check
                aria-label={option === chosen ? 'Chosen' : undefined}
                aria-hidden={option !== chosen}
                className={`size-icon-sm shrink-0 ${option === chosen ? '' : 'invisible'}`}
              />
              {option}
            </li>
          ))}
        </ul>
      )}
      {words && (
        <div className="text-prose text-primary">
          <MessageBody text={words} live={false} />
        </div>
      )}
    </ToolPanel>
  );
}

/* A worker's report: a small card with its face, what it did in the status's
   words, the first line of what it wrote, and on its latest report the pull
   request and the files it changed. Open shows the worker. */
export function ReportCard({
  worker,
  name,
  report,
  wake,
}: {
  worker: ProjectWorkerView;
  name: string;
  report: Report;
  wake: string | undefined;
}) {
  const thread = useContext(LeadThread);
  const latest = wake !== undefined && thread?.conversation.latestReports.get(worker.id) === wake;
  const line = reportLine(report.message);
  const open = () => {
    thread?.openWorker(worker.id);
  };
  return (
    <Card
      elevation="flat"
      padded
      data-testid="project-report"
      className="flex max-w-chat-card flex-col gap-1"
    >
      <div className="flex min-w-0 items-center gap-1.5 text-body">
        <ProjectAgentAvatar agent={workerAgent(worker)} />
        <span className="min-w-0 truncate text-body-strong text-primary">{name}</span>
        <span
          className={`shrink-0 ${WAITS.has(report.status) ? 'text-warning' : 'text-secondary'}`}
        >
          {REPORTED.get(report.status) ?? 'reported'}
        </span>
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Open ${name}`}
          onClick={open}
          className="ml-auto"
        >
          Open
        </Button>
      </div>
      {line && <p className="truncate pl-6 text-body text-muted">{line}</p>}
      {latest && <ReportChips worker={worker} onOpen={open} />}
    </Card>
  );
}

/** What a worker's latest report left: its pull request and the files it changed, when known. */
function ReportChips({ worker, onOpen }: { worker: ProjectWorkerView; onOpen: () => void }) {
  const pullRequest = useWorkerPullRequest(worker);
  const files = worker.changedFiles ?? 0;
  if (!pullRequest && files === 0) return null;
  return (
    // The chips' text sits on the line's edge; their fills hang into the space before it.
    <div className="flex items-center gap-1 pl-3.5">
      {pullRequest && <PullRequestChip url={pullRequest.url} read={pullRequest} />}
      {files > 0 && <FilesChip count={files} onOpen={onOpen} />}
    </div>
  );
}

/* A watched pull request that changed: the face of the worker that opened it,
   or the pull request mark when no worker did, "PR #12" with the pull
   request's own hover card, and what changed in words. A worker's row opens
   that worker. The note the lead left on the watch sits under it, on the
   lead's line, as its answer sits under a question. */
export function PullRequestWake({
  project,
  worker,
  change,
}: {
  project: ProjectView;
  worker: ProjectWorkerView | undefined;
  change: PullRequestChange;
}) {
  const thread = useContext(LeadThread);
  const opensWorker = worker !== undefined && thread !== null;
  const label = `PR #${change.number}`;
  const line = (
    <>
      {worker ? (
        <ProjectAgentAvatar agent={workerAgent(worker)} />
      ) : (
        <AvatarSlot>
          <GitPullRequest className="size-icon-sm" />
        </AvatarSlot>
      )}
      <PullRequestHover url={change.url}>
        {opensWorker ? (
          <RowVerb>{label}</RowVerb>
        ) : (
          <a
            href={change.url}
            onClick={(event) => {
              openLink(event, change.url);
            }}
            className="inline-link shrink-0 text-secondary"
          >
            {label}
          </a>
        )}
      </PullRequestHover>
      <span className="min-w-0 truncate text-muted">
        {change.changes.map(({ said, warn }) => (
          <Fragment key={said}>
            {' · '}
            <span className={warn ? 'text-warning' : undefined}>{said}</span>
          </Fragment>
        ))}
      </span>
    </>
  );
  return (
    <div>
      {opensWorker ? (
        <RowButton
          onClick={() => {
            thread.openWorker(worker.id);
          }}
        >
          {line}
        </RowButton>
      ) : (
        <RowLine>{line}</RowLine>
      )}
      {change.note && (
        <div className="mt-1.5 pl-6">
          <RowLine>
            <ProjectAgentAvatar agent={leadAgent(project)} />
            <RowVerb>Lead&apos;s note:</RowVerb>
            <RowObject title={change.note}>{change.note}</RowObject>
          </RowLine>
        </div>
      )}
    </div>
  );
}

/** How the lead answered: in words, or by letting a request run or not. */
function answeredVerb(args: Record<string, unknown>): string {
  if (args.decision === 'allow') return 'Lead allowed it';
  if (args.decision === 'deny') return 'Lead turned it down';
  return 'Lead answered:';
}

/** The first line of a worker's own words, past the status line the sidecar writes for it. */
function reportLine(message: string): string {
  return firstLine(message.trim().replace(BARE_STATUS, ''));
}
