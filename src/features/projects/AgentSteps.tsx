import { useContext, useState, type ReactNode } from 'react';
import {
  PROVIDER_KINDS,
  type ProjectView,
  type ProjectWorkerView,
  type TranscriptEvent,
} from '@droidex/protocol';
import { MessageBody } from '../../components/MessageBody';
import { ToolGroupItem } from '../../components/transcript/groups';
import { Caret, firstLine } from '../../components/transcript/primitives';
import { ProjectTranscript } from '../../components/transcript/projectTranscript';
import {
  RowBody,
  RowButton,
  RowLine,
  RowObject,
  RowToggle,
  RowVerb,
  ToolPanel,
} from '../../components/transcript/row';
import { correlateResults } from '../../components/transcript/rows';
import { droidexTool, toolResult } from '../../lib/tools';
import { PROVIDER_LABELS } from '../providers/providerIdentity';
import { CurrentProject } from './currentProject';
import { answerWords, argsOf, LeadThread } from './leadConversation';
import { ProjectAgentAvatar } from './ProjectAgentAvatar';
import { findTask, findWorker, leadAgent, taskName, workerAgent } from './projectNames';

/* A lead's steps with its workers, in the conversation where they happened:
   one quiet line each, led by the faces of who speaks and to whom, opening
   onto the words that passed. A step that did not happen keeps the quiet
   failed row every tool has. */
export function AgentSteps({ events, live }: { events: TranscriptEvent[]; live: boolean }) {
  const project = useContext(CurrentProject);
  const steps = useContext(ProjectTranscript);
  const { resultByCall } = correlateResults(events);
  const hidden = steps?.hiddenSteps(events, resultByCall, live);
  const calls = events.filter((event) => event.kind === 'tool_call' && !hidden?.has(event));
  return (
    <div className="space-y-2.5">
      {calls.map((call) => {
        const result = resultByCall.get(call);
        if (!project || result?.isError || result?.interrupted)
          return (
            <ToolGroupItem
              key={call.id}
              events={result ? [call, result] : [call]}
              sessionLive={live}
            />
          );
        const step: StepProps = {
          project,
          args: argsOf(call),
          outcome: toolResult(result?.text),
          running: live && !result,
        };
        switch (droidexTool(call.toolName)?.tool) {
          case 'start_agent':
            return <StartStep key={call.id} {...step} />;
          case 'message_agent':
            return <MessageStep key={call.id} {...step} />;
          case 'interrupt_agent':
            return <InterruptStep key={call.id} {...step} />;
          case 'answer_agent':
            return <AnswerStep key={call.id} {...step} />;
          default:
            return <ResolveStep key={call.id} {...step} />;
        }
      })}
    </div>
  );
}

interface StepProps {
  project: ProjectView;
  args: Record<string, unknown>;
  /** The call's result, read; empty while it runs. */
  outcome: Record<string, unknown>;
  running: boolean;
}

function StartStep({ project, args, outcome, running }: StepProps) {
  const thread = useContext(LeadThread);
  const { worker, name } = recipient(project, args, outcome.worker);
  const harness = PROVIDER_KINDS.find((kind) => kind === (outcome.harness ?? args.harness));
  const queued = outcome.state === 'queued';
  let verb = queued ? 'Queued' : 'Started';
  if (running) verb = 'Starting';
  const title = worker?.title ?? (typeof args.title === 'string' ? args.title : name);
  const where = harness ? ` ${queued ? 'for' : 'on'} ${PROVIDER_LABELS[harness]}` : '';
  // A worker not on the snapshot yet is drawn by its harness, or by the lead starting it.
  let face = <ProjectAgentAvatar agent={leadAgent(project)} />;
  if (worker) face = <ProjectAgentAvatar agent={workerAgent(worker)} />;
  else if (harness)
    face = <ProjectAgentAvatar agent={{ key: 'new', name: title, harness, lead: false }} />;
  const line = (
    <>
      {face}
      <RowVerb live={running}>{verb}</RowVerb>
      <RowObject className="group-hover:text-secondary">{`${title}${where}`}</RowObject>
    </>
  );
  if (!worker || !thread) return <RowLine>{line}</RowLine>;
  return (
    <RowButton
      onClick={() => {
        thread.openWorker(worker.id);
      }}
    >
      {line}
    </RowButton>
  );
}

function MessageStep({ project, args, running }: StepProps) {
  const { worker, name } = recipient(project, args, args.worker);
  const text = typeof args.text === 'string' ? args.text : '';
  let verb = args.sender === 'user' ? `Lead passed your message to ${name}` : `Lead to ${name}`;
  if (running) verb = `Writing to ${name}`;
  return (
    <Step
      faces={<Faces project={project} to={worker} />}
      verb={verb}
      preview={text}
      running={running}
    >
      <Words text={text} />
    </Step>
  );
}

function InterruptStep({ project, args, running }: StepProps) {
  const { worker, name } = recipient(project, args, args.worker);
  const reason = typeof args.reason === 'string' ? args.reason : '';
  const stopped = args.mode === 'end';
  let verb = `Lead ${stopped ? 'stopped' : 'interrupted'} ${name}`;
  if (running) verb = `${stopped ? 'Stopping' : 'Interrupting'} ${name}`;
  return (
    <Step
      faces={<Faces project={project} to={worker} />}
      verb={verb}
      preview={reason}
      running={running}
    >
      <Note text={reason} />
    </Step>
  );
}

/* An answer whose question the chat does not show, such as one from before
   the history it loaded; one it shows is drawn under its question. */
function AnswerStep({ project, args, running }: StepProps) {
  const { worker, name } = recipient(project, args, args.worker);
  const answer = answerWords(args);
  let verb = `Lead answered ${name}`;
  if (args.decision === 'allow') verb = `Lead let ${name} go ahead`;
  if (args.decision === 'deny') verb = `Lead turned down ${name}`;
  if (running) verb = `Answering ${name}`;
  return (
    <Step
      faces={<Faces project={project} to={worker} />}
      verb={verb}
      preview={answer}
      running={running}
    >
      {answer && <Words text={answer} />}
    </Step>
  );
}

/* The lead marks a task done, in its own summary's words. */
function ResolveStep({ project, args, running }: StepProps) {
  const { name } = recipient(project, args, undefined);
  const summary = typeof args.summary === 'string' ? args.summary : '';
  return (
    <Step
      faces={<Faces project={project} />}
      verb={running ? `Marking ${name} done` : `Lead marked ${name} done`}
      running={running}
    >
      {summary && <Note text={summary} />}
    </Step>
  );
}

/* One step's line: who, what, the opening of the words, and the words in full
   behind the line when there is more to read. */
function Step({
  faces,
  verb,
  preview = '',
  running,
  children,
}: {
  faces: ReactNode;
  verb: string;
  preview?: string;
  running: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const opening = firstLine(preview);
  const line = (
    <>
      {faces}
      <RowVerb live={running}>{verb}</RowVerb>
      {opening && <RowObject title={opening}>· {opening}</RowObject>}
    </>
  );
  if (!children || running) return <RowLine>{line}</RowLine>;
  return (
    <div>
      <RowToggle
        open={open}
        onToggle={() => {
          setOpen((current) => !current);
        }}
      >
        {line}
        <Caret open={open} />
      </RowToggle>
      <RowBody open={open} under="avatar">
        {children}
      </RowBody>
    </div>
  );
}

/** The lead's face, then the face of the worker it speaks to. */
function Faces({ project, to }: { project: ProjectView; to?: ProjectWorkerView }) {
  return (
    <>
      <ProjectAgentAvatar agent={leadAgent(project)} />
      {to && <ProjectAgentAvatar agent={workerAgent(to)} />}
    </>
  );
}

/** One agent's words to another, read as a message. */
function Words({ text }: { text: string }) {
  return (
    <ToolPanel tone="quiet" className="text-prose">
      <MessageBody text={text} live={false} />
    </ToolPanel>
  );
}

/** A short note the lead gave with a step: a reason or a summary. */
function Note({ text }: { text: string }) {
  return (
    <ToolPanel tone="quiet">
      <p className="whitespace-pre-wrap text-body text-secondary">{text}</p>
    </ToolPanel>
  );
}

/** Whom a step is for: the worker it names, else its task's latest worker, and what to call it. */
function recipient(
  project: ProjectView,
  args: Record<string, unknown>,
  workerId: unknown,
): { worker: ProjectWorkerView | undefined; name: string } {
  const task = typeof args.task === 'string' ? args.task : '';
  const worker =
    typeof workerId === 'string'
      ? findWorker(project, workerId)?.worker
      : findTask(project, task)?.workers.at(-1);
  return { worker, name: worker?.title ?? taskName(project, task) };
}
