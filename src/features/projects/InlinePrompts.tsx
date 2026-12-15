import { useContext, useState, type KeyboardEvent, type Ref } from 'react';
import { Check, PenLine, X } from '@droidex/icons';
import type { PermissionRequest, ProjectView } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ChoiceRow, handleChoiceKeys } from '../../components/ui/Choice';
import { Input } from '../../components/ui/Field';
import { Caret } from '../../components/transcript/primitives';
import {
  RowBody,
  RowLine,
  RowToggle,
  ToolOutput,
  ToolPanel,
} from '../../components/transcript/row';
import { ApprovalBody } from './ApprovalBody';
import { CurrentProject } from './currentProject';
import { wakeWords } from './givenAnswers';
import { ProjectAgentAvatar } from './ProjectAgentAvatar';
import { withoutSubject } from './projectNames';
import { answeredWord, askedBy, gateWords, promptFrom, type PromptFrom } from './promptWords';
import { ALLOW, useAnswers, waitingCardId, type Answering } from './waitingAnswers';
import { unreadable, useWaitingEntries, type WaitingEntry } from './waitingEntries';

/** An answer the user wrote to the lead, shown answered until the wake that passes it on. */
export interface GivenAnswer {
  key: string;
  prompt: string;
  answer: string;
  /** The words the wake passes it on in; the lead's chat shows it from then on. */
  recordedAs: string;
}

/* What waits on the user, in the lead's chat below the conversation, most
   blocking first. Where each answer stands is kept once for the Project view
   (waitingAnswers.ts), so the Needs you group says the same. */
export function InlinePrompts({
  ref,
  project,
  onOpenWorker,
  onAnswered,
}: {
  ref: Ref<HTMLElement>;
  project: ProjectView;
  onOpenWorker: (workerId: string) => void;
  onAnswered: (answer: GivenAnswer) => void;
}) {
  const entries = useWaitingEntries(project);
  const answers = useAnswers();

  const answer = async (entry: WaitingEntry, prompt: string, text: string): Promise<boolean> => {
    const sent = await answers.answer(entry, text);
    if (!sent || entry.kind === 'permission') return sent;
    // The user's own words reach the lead in a wake; every other answer is
    // already kept in the lead's chat.
    const { kind, options } = entry.item;
    if (kind === 'question' || (kind === 'failure' && options.length === 0))
      onAnswered({
        key: entry.key,
        prompt,
        answer: text.trim(),
        recordedAs: wakeWords(kind, prompt, text.trim()),
      });
    return true;
  };

  if (entries.length === 0) return null;
  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-label="Needs your input"
      data-testid="project-waiting"
      className="mx-auto flex min-w-0 max-w-transcript flex-col gap-6 pt-6 focus:outline-none"
    >
      {entries.map((entry) => (
        <PromptCard
          key={entry.key}
          project={project}
          entry={entry}
          answering={answers.answering(entry.key)}
          onAnswer={(prompt, text) => answer(entry, prompt, text)}
          onOpenWorker={onOpenWorker}
        />
      ))}
    </section>
  );
}

/** What an entry asks, and the answers it takes. */
interface Asked {
  text: string;
  /** Approved or denied with two buttons; anything else takes lettered choices. */
  approval: boolean;
  /** The worker's whole request, read here before it is answered. */
  request?: PermissionRequest;
  choices: string[];
  /** Shown when the entry also takes the user's own words. */
  replyPlaceholder?: string;
  /** Why an approval is not offered. */
  note?: string;
}

// A request that does not say what it would do cannot be agreed to.
const UNREADABLE = "The worker didn't say what this would do, so it can't be approved here.";
const UNSEEN = "This window doesn't have the worker's request, so it can't be approved here.";

// A gate on a worker's own request is approved only with that request in hand.
function gateNote(requestId: string | undefined, request: PermissionRequest | undefined) {
  if (requestId && !request) return UNSEEN;
  if (request && unreadable(request)) return UNREADABLE;
  return undefined;
}

function asked(entry: WaitingEntry): Asked {
  if (entry.kind === 'permission') {
    const { request } = entry;
    const blind = unreadable(request);
    return {
      text: request.title || 'A worker asks for permission',
      approval: true,
      request,
      choices: [ALLOW, 'Deny'],
      ...(blind && { note: UNREADABLE }),
    };
  }
  const { item, permission } = entry;
  switch (item.kind) {
    case 'question':
      return {
        text: item.text,
        approval: false,
        choices: item.options,
        replyPlaceholder: 'Something else',
      };
    case 'failure':
      // A failure's options are what DROIDEX can do about it; without them, the user tells the lead.
      return item.options.length > 0
        ? { text: item.text, approval: false, choices: item.options }
        : {
            text: item.text,
            approval: false,
            choices: [],
            replyPlaceholder: 'Tell the lead what to do',
          };
    case 'wake-cap':
      return { text: item.text, approval: false, choices: ['Continue', 'Stop'] };
    case 'gate': {
      const note = gateNote(item.requestId, permission?.request);
      return {
        text: item.text,
        approval: true,
        ...(permission && { request: permission.request }),
        choices: ['Approve', 'Deny'],
        ...(note && { note }),
      };
    }
  }
}

function PromptCard({
  project,
  entry,
  answering: { busy, error, sent },
  onAnswer,
  onOpenWorker,
}: {
  project: ProjectView;
  entry: WaitingEntry;
  answering: Answering;
  onAnswer: (prompt: string, text: string) => Promise<boolean>;
  onOpenWorker: (workerId: string) => void;
}) {
  const archived = project.archivedAt !== undefined;
  const ask = asked(entry);
  const from = promptFrom(project, entry);
  const [approve, deny] = ask.choices;
  const answerApproval = (yes: boolean) => void onAnswer(ask.text, yes ? approve : deny);
  // Enter approves only with focus on the card itself, as the Needs you row leaves it.
  const onCardKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' || event.target !== event.currentTarget) return;
    if (!ask.approval || ask.note || busy || archived || sent) return;
    event.preventDefault();
    answerApproval(true);
  };

  return (
    <div
      id={waitingCardId(entry.key)}
      tabIndex={-1}
      data-testid="project-prompt"
      onKeyDown={onCardKeys}
      className="flex w-full min-w-0 max-w-chat-card flex-col gap-2 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
    >
      <PromptHeading from={from} onOpenWorker={onOpenWorker} />
      <Card
        role="group"
        aria-label={`${from.agent.name} ${from.phrase}`}
        aria-busy={busy}
        className="flex flex-col p-1.5"
      >
        {ask.approval ? (
          <ApprovalBody
            {...approvalWords(entry, ask.text)}
            request={ask.request}
            note={ask.note}
            busy={busy}
            archived={archived}
            onAnswer={answerApproval}
          />
        ) : (
          <Choices ask={ask} archived={archived} busy={busy} sent={sent} onAnswer={onAnswer} />
        )}
        {error && (
          <p role="alert" className="px-2 pb-1 pt-0.5 text-caption text-danger">
            {error}
          </p>
        )}
      </Card>
    </div>
  );
}

/* One line: an amber dot, who asks, and what it wants, in words that finish
   the sentence. The avatar and name open that worker, as they do everywhere. */
function PromptHeading({
  from,
  onOpenWorker,
}: {
  from: PromptFrom;
  onOpenWorker: (workerId: string) => void;
}) {
  const { agent, workerId, phrase } = from;
  const face = (
    <>
      <ProjectAgentAvatar agent={agent} />
      <span className="min-w-0 truncate text-body-strong text-primary">{agent.name}</span>
    </>
  );
  return (
    <div className="flex h-6 min-w-0 items-center gap-2 px-1 text-body">
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" />
      {workerId ? (
        <button
          type="button"
          aria-label={`Open ${agent.name}`}
          onClick={() => {
            onOpenWorker(workerId);
          }}
          className="flex min-w-0 items-center gap-1.5 rounded-sm transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          {face}
        </button>
      ) : (
        <span className="flex min-w-0 items-center gap-1.5">{face}</span>
      )}
      {/* Laid out by the gap; the space keeps the words apart when read as text. */}{' '}
      <span className="shrink-0 text-muted">{phrase}</span>
    </div>
  );
}

/* A gate says what it wants in the sidecar's words, its command apart; a
   worker's own request says it in its title. */
function approvalWords(entry: WaitingEntry, text: string) {
  if (entry.kind === 'permission') return { sentence: text };
  const words = gateWords(text);
  return { ...words, command: entry.item.command ?? words.command };
}

/* A question, a failure or the lead's pause: its words, then lettered choices
   and the user's own words when it takes them. */
function Choices({
  ask,
  archived,
  busy,
  sent,
  onAnswer,
}: {
  ask: Asked;
  archived: boolean;
  busy: boolean;
  sent: boolean;
  onAnswer: (prompt: string, text: string) => Promise<boolean>;
}) {
  // Letters pick and arrows move between the choices once focus is on one.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLElement && event.target.hasAttribute('data-choice'))
      handleChoiceKeys(event);
  };
  let answers;
  if (archived)
    answers = (
      <p className="px-2 pb-1.5 text-caption text-muted">Unarchive the project to answer.</p>
    );
  else if (sent)
    answers = (
      <p className="px-2 pb-1.5 text-caption text-muted">
        Sent to the lead. This stays open until the lead settles it.
      </p>
    );
  else
    answers = (
      <>
        {ask.choices.map((choice, index) => (
          // Busy rows stay focusable, so focus is still on the answer if it fails.
          <ChoiceRow
            key={choice}
            index={index}
            label={choice}
            aria-disabled={busy}
            onClick={() => void onAnswer(ask.text, choice)}
          />
        ))}
        {ask.replyPlaceholder && (
          <ReplyForm
            placeholder={ask.replyPlaceholder}
            busy={busy}
            onSend={(words) => onAnswer(ask.text, words)}
          />
        )}
        {busy && <p className="px-2 pb-1 text-caption text-muted">Sending…</p>}
      </>
    );
  return (
    <div className="flex flex-col" onKeyDown={onKeyDown}>
      <p className="whitespace-pre-wrap break-words px-2 pb-1.5 pt-1 text-body-strong text-primary">
        {withoutSubject(ask.text)}
      </p>
      {answers}
    </div>
  );
}

/* The user's own words, for a prompt that takes them. */
function ReplyForm({
  placeholder,
  busy,
  onSend,
}: {
  placeholder: string;
  busy: boolean;
  onSend: (words: string) => Promise<boolean>;
}) {
  const [words, setWords] = useState('');
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void onSend(words).then((sent) => {
          if (sent) setWords('');
        });
      }}
    >
      <Input
        variant="embedded"
        className="h-8 rounded-lg pl-2 pr-0.5 focus-within:bg-elevated hover:bg-elevated"
        value={words}
        disabled={busy}
        aria-label={placeholder}
        placeholder={placeholder}
        onChange={(event) => {
          setWords(event.target.value);
        }}
        leading={
          <span className="mr-2.5 flex size-5 items-center justify-center">
            <PenLine className="size-icon-sm" />
          </span>
        }
        actions={
          <Button
            type="submit"
            variant="ghost"
            size="sm"
            disabled={busy || !words.trim()}
            className={words.trim() ? undefined : 'invisible'}
          >
            Send
          </Button>
        }
      />
    </form>
  );
}

/* A prompt the user answered, one line in the lead's chat: who asked and
   what the user said, opening to what was asked as it was. */
export function AnsweredPrompt({ prompt, answer }: { prompt: string; answer: string }) {
  const project = useContext(CurrentProject);
  const [open, setOpen] = useState(false);
  const agent = project ? askedBy(project, prompt, answer) : undefined;
  const asked = gateWords(prompt);
  const Mark = answer === 'Deny' ? X : Check;
  const line = (
    <>
      <Mark aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />
      {agent && <ProjectAgentAvatar agent={agent} />}
      {/* A worker's own request names no worker; its words say what it was. */}
      <span className="min-w-0 truncate text-secondary">{agent?.name ?? asked.sentence}</span>
      <span className="shrink-0 text-muted">· {answeredWord(answer)}</span>
    </>
  );
  // It opens only onto more than the line already says.
  const more =
    agent !== undefined ||
    asked.command !== undefined ||
    asked.why !== undefined ||
    asked.sentence.includes('\n');
  if (!more)
    return (
      <div data-testid="project-answered">
        <RowLine>{line}</RowLine>
      </div>
    );
  return (
    <div data-testid="project-answered">
      <RowToggle
        open={open}
        onToggle={() => {
          setOpen((was) => !was);
        }}
      >
        {line}
        <Caret open={open} />
      </RowToggle>
      <RowBody open={open}>
        <div className="flex flex-col gap-2 text-body">
          <p className="whitespace-pre-wrap break-words text-secondary">{asked.sentence}</p>
          {asked.command && (
            <ToolPanel tone="recessed">
              <ToolOutput tone="faint" command>
                {asked.command}
              </ToolOutput>
            </ToolPanel>
          )}
          {asked.why && <p className="break-words text-muted">{asked.why}</p>}
        </div>
      </RowBody>
    </div>
  );
}
