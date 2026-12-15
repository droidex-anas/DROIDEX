import { useEffect, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import { ArrowRight, Check, PenLine } from '@droidex/icons';
import type { PermissionRequest, ProjectView } from '@droidex/protocol';
import { bridge } from '../../lib/bridge';
import { respondPermission } from '../../lib/commands';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Input } from '../../components/ui/Field';
import { useScrolling } from '../../components/ui/useScrolling';
import { answerProject } from './projectCommands';
import { wakeWords } from './givenAnswers';
import { ProjectAgentAvatar } from './ProjectAgentAvatar';
import { findTask, findWorker, withoutSubject, workerAgent } from './projectNames';
import { unreadable, useWaitingEntries, type WaitingEntry } from './waitingEntries';

/** An answer the user wrote to the lead, shown answered until the wake that passes it on. */
export interface GivenAnswer {
  key: string;
  prompt: string;
  answer: string;
  /** The words the wake passes it on in; the lead's chat shows it from then on. */
  recordedAs: string;
}

/** Where an answer to one entry stands. Kept by entry, not by its card, which
    goes while a gate's answer is delivered and comes back if it fails. */
interface Answering {
  busy: boolean;
  error: string | null;
  /** A failure's answer reached the lead, which settles the failure. */
  sent: boolean;
  /** A worker's request was answered, and the worker has not taken it yet. */
  unconfirmed: boolean;
}

const IDLE: Answering = { busy: false, error: null, sent: false, unconfirmed: false };
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const ALLOW = 'Allow once';

/* What waits on the user, in the lead's chat below the conversation, most
   blocking first. */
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
  const [answering, setAnswering] = useState<Readonly<Partial<Record<string, Answering>>>>({});
  const update = (key: string, next: Partial<Answering>) => {
    setAnswering((all) => ({ ...all, [key]: { ...IDLE, ...all[key], ...next } }));
  };
  // An answer sent just before the connection dropped may never have reached
  // the worker; a request still waiting takes it again.
  useEffect(
    () =>
      bridge.onReconnected(() => {
        setAnswering((all) =>
          Object.fromEntries(
            Object.entries(all).map(([key, state]) => [key, state?.unconfirmed ? IDLE : state]),
          ),
        );
      }),
    [],
  );

  const answer = async (entry: WaitingEntry, prompt: string, text: string): Promise<boolean> => {
    const sent = text.trim();
    if (answering[entry.key]?.busy || !sent) return false;
    if (entry.kind === 'permission') {
      const { request } = entry;
      // The card stays, busy, until the worker takes the answer and the request
      // goes; the lead's chat then keeps the answer.
      const delivered = respondPermission(
        request.appSessionId,
        request.requestId,
        sent === ALLOW ? 'proceed_once' : 'refuse',
      );
      update(
        entry.key,
        delivered
          ? { busy: true, error: null, unconfirmed: true }
          : { busy: false, error: "DROIDEX isn't connected. Try again once it is." },
      );
      return delivered;
    }
    const { kind, options } = entry.item;
    update(entry.key, { busy: true, error: null });
    try {
      await answerProject(project.id, entry.key, sent);
      // A failure stays until the lead settles it; the user's answer has reached the lead.
      update(entry.key, { busy: false, sent: kind === 'failure' });
      // The user's own words reach the lead in a wake; every other answer is
      // already kept in the lead's chat.
      if (kind === 'question' || (kind === 'failure' && options.length === 0))
        onAnswered({
          key: entry.key,
          prompt,
          answer: sent,
          recordedAs: wakeWords(kind, prompt, sent),
        });
      return true;
    } catch (failure) {
      update(entry.key, {
        busy: false,
        error: failure instanceof Error ? failure.message : String(failure),
      });
      return false;
    }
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
          answering={answering[entry.key] ?? IDLE}
          onAnswer={(prompt, text) => answer(entry, prompt, text)}
          onOpenWorker={onOpenWorker}
        />
      ))}
    </section>
  );
}

/** What an entry asks, and the answers it takes. */
interface Asked {
  kind: string;
  text: string;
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
      kind: 'Permission',
      text: request.title || 'A worker asks for permission',
      request,
      choices: blind ? ['Deny'] : [ALLOW, 'Deny'],
      ...(blind && { note: UNREADABLE }),
    };
  }
  const { item, permission } = entry;
  switch (item.kind) {
    case 'question':
      return {
        kind: 'Question',
        text: item.text,
        choices: item.options,
        replyPlaceholder: 'Something else',
      };
    case 'failure':
      // A failure's options are what DROIDEX can do about it; without them, the user tells the lead.
      return item.options.length > 0
        ? { kind: 'Failed', text: item.text, choices: item.options }
        : {
            kind: 'Failed',
            text: item.text,
            choices: [],
            replyPlaceholder: 'Tell the lead what to do',
          };
    case 'wake-cap':
      return { kind: 'Lead paused', text: item.text, choices: ['Continue', 'Stop'] };
    case 'gate': {
      const note = gateNote(item.requestId, permission?.request);
      return {
        kind: 'Approval',
        text: item.text,
        ...(permission && { request: permission.request }),
        choices: note ? ['Deny'] : ['Approve', 'Deny'],
        ...(note && { note }),
      };
    }
  }
}

/* What a card says. The sidecar's own lines (a gate, a failure) open with the
   agent the card already shows, so that goes; everything after it is shown as
   written. A gate's command is shown apart, exactly as it will run. */
function shownWords(entry: WaitingEntry, text: string): { words: string; command?: string } {
  if (entry.kind === 'permission') return { words: text };
  const { item } = entry;
  if (item.kind !== 'gate' && item.kind !== 'failure') return { words: text };
  const words = withoutSubject(text);
  const command = item.kind === 'gate' ? item.command : undefined;
  if (!command) return { words };
  const lines = words.split('\n').filter((line) => line !== `Command: ${command}`);
  return { words: lines.join('\n'), command };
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
  const { words, command } = shownWords(entry, ask.text);
  const taskId = entry.kind === 'permission' ? entry.taskId : entry.item.taskId;
  const workerId =
    entry.kind === 'permission'
      ? entry.workerId
      : (entry.item.workerId ?? entry.permission?.workerId);
  const worker = workerId ? findWorker(project, workerId)?.worker : undefined;
  const task = taskId ? findTask(project, taskId) : undefined;
  const openable = worker?.appSessionId !== undefined;

  // Letters pick and arrows move between the choices once focus is on one;
  // keys anywhere else, such as in the composer or a request's detail, are left alone.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.target instanceof HTMLElement) || !event.target.hasAttribute('data-choice')) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-choice]')];
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const at = rows.findIndex((row) => row === event.target);
      const step = event.key === 'ArrowDown' ? 1 : rows.length - 1;
      rows.at((at + step) % rows.length)?.focus();
      return;
    }
    const index = event.key.length === 1 ? LETTERS.indexOf(event.key.toUpperCase()) : -1;
    const row = index < 0 ? undefined : rows.at(index);
    if (!row) return;
    event.preventDefault();
    row.click();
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
        {ask.note && <p className="px-2 pb-1.5 text-caption text-muted">{ask.note}</p>}
        {ask.choices.map((choice, index) => (
          // Busy rows stay focusable, so focus is still on the answer if it fails.
          <button
            key={choice}
            type="button"
            data-choice
            aria-disabled={busy}
            onClick={() => void onAnswer(ask.text, choice)}
            className="group flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors duration-150 hover:bg-elevated focus-visible:bg-elevated focus-visible:outline-none aria-disabled:opacity-50 aria-disabled:hover:bg-transparent"
          >
            <kbd className="flex size-5 shrink-0 items-center justify-center rounded-md bg-elevated font-sans text-caption font-medium text-secondary transition-colors duration-150 group-hover:bg-active group-focus-visible:bg-active">
              {LETTERS[index]}
            </kbd>
            <span className="min-w-0 flex-1 break-words text-body text-primary">{choice}</span>
            <ArrowRight
              aria-hidden="true"
              className="size-icon-sm shrink-0 text-muted opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
            />
          </button>
        ))}
        {ask.replyPlaceholder && (
          <ReplyForm
            placeholder={ask.replyPlaceholder}
            busy={busy}
            onSend={(words) => onAnswer(ask.text, words)}
          />
        )}
      </>
    );

  return (
    <div data-testid="project-prompt" className="flex w-full min-w-0 max-w-bubble flex-col gap-2">
      {/* In a narrow chat the name wraps under the badge rather than truncating away. */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span
          aria-hidden="true"
          className="flex size-4 shrink-0 items-center justify-center rounded-full bg-warning-soft"
        >
          <span className="size-1.5 rounded-full bg-warning" />
        </span>
        <Badge tone="warning">Needs your input</Badge>
        <span className="shrink-0 text-caption text-muted">{ask.kind}</span>
        {(worker ?? task) && (
          <span className="flex min-w-0 max-w-full items-center gap-1.5 text-caption text-muted">
            {worker && <ProjectAgentAvatar agent={workerAgent(worker)} />}
            <span className="truncate">{worker?.title ?? task?.title}</span>
          </span>
        )}
        {worker && openable && (
          <Button
            variant="ghost"
            size="sm"
            className="-my-1 ml-auto"
            aria-label={`Open ${worker.title}`}
            onClick={() => {
              onOpenWorker(worker.id);
            }}
          >
            Open
          </Button>
        )}
      </div>
      <Card
        role="group"
        aria-label={words}
        aria-busy={busy}
        onKeyDown={onKeyDown}
        className="flex flex-col p-1.5"
      >
        {/* An approval's words are the request itself, which can run long. */}
        {ask.kind === 'Approval' ? (
          <Bounded label="Approval" className="px-2 pb-1.5 pt-1 text-body-strong text-primary">
            {words}
          </Bounded>
        ) : (
          <p className="whitespace-pre-wrap break-words px-2 pb-1.5 pt-1 text-body-strong text-primary">
            {words}
          </p>
        )}
        {command && <CodeBlock label="Command" text={command} />}
        {ask.request && <RequestDetail request={ask.request} asked={ask.text} />}
        {answers}
        {error && (
          <p role="alert" className="px-2 pb-1 pt-0.5 text-caption text-danger">
            {error}
          </p>
        )}
      </Card>
    </div>
  );
}

/* Everything a worker's request would do, read in full before it is answered. */
function RequestDetail({ request, asked }: { request: PermissionRequest; asked: string }) {
  const detail = request.detail.trim();
  const diff = request.diff?.trim() ? request.diff : '';
  // A gate's own words often carry the whole command already.
  return (
    <>
      {detail && !asked.includes(detail) && <CodeBlock label="Request" text={detail} />}
      {diff && <CodeBlock label="Changes" text={diff} />}
    </>
  );
}

function CodeBlock({ label, text }: { label: string; text: string }) {
  return (
    <div className="mx-2 mb-1.5 rounded-md bg-code">
      <Bounded label={label} className="px-2.5 py-1.5 font-mono text-code text-secondary">
        {text}
      </Bounded>
    </div>
  );
}

/* Long text in a block of its own height, read by scrolling it, from the keyboard too. */
function Bounded({
  label,
  className,
  children,
}: {
  label: string;
  className: string;
  children: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useScrolling(ref);
  return (
    <div
      ref={ref}
      role="region"
      tabIndex={0}
      aria-label={label}
      className={`scrollbar-while-scrolling scroll-fade-y max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-md focus-visible:bg-elevated focus-visible:outline-none ${className}`}
    >
      {children}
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

/** A prompt the user answered: what was asked, quiet, over the answer they gave. */
export function AnsweredCard({ prompt, answer }: { prompt: string; answer: string }) {
  return (
    <Card data-testid="project-answered" className="flex w-full max-w-bubble flex-col gap-1 p-1.5">
      <p className="whitespace-pre-wrap break-words px-2 pt-0.5 text-body text-muted">
        {withoutSubject(prompt)}
      </p>
      <p className="flex min-w-0 items-center gap-2.5 rounded-lg bg-elevated px-2 py-1.5 text-body text-primary">
        <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{answer}</span>
        <Check aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />
      </p>
    </Card>
  );
}
