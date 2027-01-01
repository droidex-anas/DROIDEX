import { useEffect, useState } from 'react';
import {
  PULL_REQUEST_ASK,
  type BotLook,
  type SessionSummary,
  type SessionTeammate,
  type TranscriptEvent,
} from '@droidex/protocol';
import { openBotChat } from '../../components/bots/botChatOpen';
import { useBotStatus } from '../../components/bots/botStatus';
import { OpensMark } from '../../components/bots/kit/BotCard';
import { SentText } from '../../components/transcript/BotText';
import { chatNotices, type ChatNotice } from '../../components/transcript/chatNoticeText';
import { BesideBubble, CopyButton } from '../../components/transcript/ResponseActions';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import {
  chatTool,
  messagedTeammate,
  savedTeammate,
  spawnedChat,
  toolArgString,
  type SpawnedChat,
} from '../../lib/tools';
import { useTeammates } from './client';
import { TeammateFace } from './TeammateFace';
import { TeammateLine } from './TeammateLine';
import { TeammateProposal } from './TeammateProposal';
import { useReadAnswer } from './useRead';
import { ANSWER_COMES_MS, useStanding } from './useStanding';

interface TeammateCallProps {
  call: TranscriptEvent;
  result?: TranscriptEvent;
  /** Whether the conversation that asked is still running. */
  sessionLive: boolean;
}

/** What this chat's agent did with a teammate: gave it something to do, changed it, or proposes it. */
export default function TeammateMessage({ call, result, sessionLive }: TeammateCallProps) {
  const saved = savedTeammate(result?.text);
  if (result && saved?.isNew) return <TeammateProposal call={call} result={result} />;
  if (saved) return <ChangedMessage id={saved.id} />;
  if (messagedTeammate(call, result)?.toLowerCase() === 'bot')
    return <ToldBot isRefused={result !== undefined && !spawnedChat(result.text)} />;
  return <Given call={call} result={result} sessionLive={sessionLive} />;
}

/** A message to Bot, which answers in its own chat and not here. */
function ToldBot({ isRefused }: { isRefused: boolean }) {
  const { name, look } = useBotStatus();
  return (
    <div className="-mx-2 max-w-chat-card">
      <button
        type="button"
        onClick={openBotChat}
        className="flex h-control-md w-full items-center gap-2 rounded-md px-2 text-left text-body text-muted transition-colors duration-quick ease-out hover:bg-elevated"
      >
        <TeammateFace look={look} size={20} />
        <span className="min-w-0 flex-1 truncate">
          {isRefused ? 'Couldn’t reach' : 'Messaged'}{' '}
          <span className="font-medium text-primary">{name}</span>
        </span>
        <OpensMark />
      </button>
    </div>
  );
}

function ChangedMessage({ id }: { id: string }) {
  const dispatch = useStoreDispatch();
  const loaded = useTeammates((all) => all.loaded);
  const teammate = useTeammates((all) => all.teammates).find((one) => one.id === id);
  if (!loaded) return <div className="h-16" aria-busy="true" />;
  if (!teammate) return <p className="text-body text-muted">This teammate was removed.</p>;
  return (
    <SentText
      face={<TeammateFace look={teammate.look} size={28} />}
      name={teammate.name}
      text="Got it, I’ll do it that way."
      onOpen={() => {
        dispatch({ type: 'OPEN_TEAMMATES', teammateId: id });
      }}
    />
  );
}

/** A teammate this chat's agent passed a message on to, or gave a piece of work. */
function Given({ call, result, sessionLive }: TeammateCallProps) {
  const spawned = spawnedChat(result?.text);
  const chat = useStoreSelector(({ sessions }) =>
    spawned && Object.hasOwn(sessions, spawned.id) ? sessions[spawned.id] : undefined,
  );
  const messaged = messagedTeammate(call, result);
  const asked = messaged ?? toolArgString(call.toolArgs, 'teammate')?.trim() ?? '';
  const saved = useTeammates((all) => all.teammates).find(
    ({ name }) => name.toLowerCase() === asked.toLowerCase(),
  );
  const { outcome, isRepeat } = useStoreSelector(({ transcripts }) => {
    const { toolUseId: id, appSessionId: chatId } = call;
    const all = id && Object.hasOwn(transcripts, chatId) && givenIn(transcripts[chatId]);
    return all
      ? { outcome: all.outcomes.get(id), isRepeat: all.repeats.has(id) }
      : { outcome: undefined, isRepeat: false };
  }, shallowEqual);
  const isNext = useIsNext(call, spawned);
  const starting = spawned ? spawned.waiting : !result && sessionLive;
  let missing = spawned ? 'No longer here' : 'Didn’t start';
  if (starting) missing = 'Starting…';
  // Its answer takes its place, as a message from the teammate.
  if (messaged && outcome && outcome !== 'stopped') return null;
  // The line above tells of this job already.
  if (isRepeat) return null;
  // Only a message to a job of its own names what that job is about.
  const isJob = !messaged || spawned?.title !== undefined;
  return (
    <Work
      chat={chat}
      teammate={chat?.teammate ?? saved ?? { name: asked }}
      job={
        isJob ? (chat?.title ?? spawned?.title ?? toolArgString(call.toolArgs, 'title')) : undefined
      }
      outcome={outcome}
      askedBy={messaged === undefined ? undefined : call.appSessionId}
      isNext={isNext}
      starting={starting}
      missing={missing}
    />
  );
}

type Outcome = NonNullable<ChatNotice['report']>;

interface GivenWork {
  /** What came of each thing, by its call or status. Each chat answers in the order it was asked. */
  outcomes: ReadonlyMap<string, Outcome>;
  /** The calls that wrote again to a job the same turn already has a line for. */
  repeats: ReadonlySet<string>;
}

const given = new WeakMap<readonly TranscriptEvent[], GivenWork>();

/** What a chat gave others to do. */
function givenIn(events: readonly TranscriptEvent[]): GivenWork {
  const known = given.get(events);
  if (known) return known;
  const found = new Map<string, Outcome>();
  const repeats = new Set<string>();
  const jobs = new Set<string>();
  const sent = new Set<string>();
  const waiting = new Map<string, string[]>();
  for (const event of events) {
    const { kind, author, text, toolUseId } = event;
    if (author === 'user') jobs.clear();
    if (kind === 'tool_call' && toolUseId) {
      const tool = chatTool(event);
      if (tool === 'session_send' || tool === 'session_start') sent.add(toolUseId);
    } else if (kind === 'tool_result' && toolUseId && sent.delete(toolUseId)) {
      const work = spawnedChat(text);
      if (!work) continue;
      if (work.title && jobs.has(work.id)) {
        repeats.add(toolUseId);
        continue;
      }
      if (work.title) jobs.add(work.id);
      waiting.set(work.id, [...(waiting.get(work.id) ?? []), toolUseId]);
    } else if (kind === 'status' && text) {
      const chat = PULL_REQUEST_ASK.exec(text)?.[2];
      if (chat) waiting.set(chat, [...(waiting.get(chat) ?? []), event.id]);
    } else if (author === 'user' && waiting.size > 0) {
      for (const { chat, report } of chatNotices(text) ?? []) {
        const asked = chat && report && waiting.get(chat)?.shift();
        if (asked) found.set(asked, report);
      }
    }
  }
  const all = { outcomes: found, repeats };
  given.set(events, all);
  return all;
}

/** Whether a message still waits for the teammate to finish something else. */
function useIsNext(call: TranscriptEvent, sent: SpawnedChat | null): boolean {
  const isHeld = sent?.waiting === true;
  const from = `(chat ${call.appSessionId})`;
  return useStoreSelector(
    ({ transcripts }) =>
      isHeld &&
      Object.hasOwn(transcripts, sent.id) &&
      !transcripts[sent.id].some(
        ({ author, ts, text }) => author === 'user' && ts >= call.ts && text?.includes(from),
      ),
  );
}

/** A teammate DROIDEX asked about the pull request this chat opened. */
export function PullRequestAsk({ status }: { status: TranscriptEvent }) {
  const [, name = '', id = ''] = PULL_REQUEST_ASK.exec(status.text ?? '') ?? [];
  const chat = useStoreSelector(({ sessions }) =>
    Object.hasOwn(sessions, id) ? sessions[id] : undefined,
  );
  const outcome = useStoreSelector(({ transcripts }) =>
    Object.hasOwn(transcripts, status.appSessionId)
      ? givenIn(transcripts[status.appSessionId]).outcomes.get(status.id)
      : undefined,
  );
  // Its answer takes its place, as a message from the teammate.
  if (outcome && outcome !== 'stopped') return <div data-answer />;
  return (
    <Work
      chat={chat}
      teammate={chat?.teammate ?? { name }}
      job={undefined}
      outcome={outcome}
      askedBy={status.appSessionId}
      missing="No longer here"
    />
  );
}

function Work({
  chat,
  teammate: { name, look },
  job,
  outcome,
  askedBy,
  isNext = false,
  starting = false,
  missing = '',
}: {
  chat: SessionSummary | undefined;
  teammate: { name: string; look?: BotLook };
  job: string | undefined;
  /** What it came back with. Its conversation can be at other work since. */
  outcome?: Outcome | undefined;
  /** The chat that wrote it a message, which its answer takes the place of. */
  askedBy?: string | undefined;
  isNext?: boolean;
  starting?: boolean;
  /** Said while there is no chat to tell of. */
  missing?: string;
}) {
  const standing = useStanding(chat);
  const hasJustStopped = useJustStopped(standing.status === 'running');
  let { status, says } = standing;
  if (!chat) {
    if (starting) status = 'running';
    says = missing;
  } else if (outcome === 'failed' || outcome === 'stopped') {
    status = outcome;
    says = outcome === 'failed' ? 'Didn’t finish' : 'Stopped';
  } else if (isNext) {
    status = 'waiting';
    says = 'Next in line';
  } else if (askedBy && hasJustStopped && status === 'done') {
    status = 'running';
    says = 'Working…';
  } else if (outcome === 'finished' || status === 'done') {
    status = 'done';
    says = 'Answered';
  }
  return (
    <TeammateLine
      name={name}
      look={look}
      job={job}
      status={status}
      says={says}
      chat={chat}
      askedBy={chat?.teammate?.own ? askedBy : undefined}
    />
  );
}

function useJustStopped(working: boolean): boolean {
  const [isRecent, setIsRecent] = useState(working);
  useEffect(() => {
    if (working) {
      setIsRecent(true);
      return;
    }
    const timer = setTimeout(() => {
      setIsRecent(false);
    }, ANSWER_COMES_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [working]);
  return isRecent && !working;
}

/** What a teammate came back with, as a message from it. */
export function TeammateAnswer({
  notice: { body, chat, report },
  teammate: { name, look },
}: {
  notice: ChatNotice;
  teammate: SessionTeammate;
}) {
  const dispatch = useStoreDispatch();
  useReadAnswer(chat, body);
  const face = <TeammateFace look={look} size={28} />;
  if (report === 'failed')
    return (
      <p className="flex items-start gap-3 text-body text-muted">
        {face}
        <span className="min-w-0 py-1">
          <span className="font-medium text-secondary">{name}</span> couldn’t answer.{' '}
          {body.replace(/^Failed: /, '')}
        </span>
      </p>
    );
  return (
    <div className="group/msg">
      <SentText
        face={face}
        name={name}
        text={body}
        onOpen={() => {
          if (chat) dispatch({ type: 'SET_ACTIVE_SESSION', id: chat });
        }}
        beside={
          <BesideBubble>
            <CopyButton text={body} label="Copy response" onHover />
          </BesideBubble>
        }
      />
    </div>
  );
}
