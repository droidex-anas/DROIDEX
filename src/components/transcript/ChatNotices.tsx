import { Fragment, lazy, useContext, useState } from 'react';
import { CornerDownRight } from '@droidex/icons';
import { useStoreSelector } from '../../hooks/useStore';
import { ProjectUserWords } from '../../features/projects/projectUserWords';
import { MessageBody } from '../MessageBody';
import { LazyBoundary } from '../ui/LazyBoundary';
import type { ChatNotice } from './chatNoticeText';
import { ClampedBlock } from './ClampedBlock';
import { loadTeammateAnswer } from './lazyCards';
import { MessageBubble } from './messageBubble';
import { Caret } from './primitives';
import { RowBody, RowLine, RowObject, RowToggle, RowVerb, ToolPanel } from './row';
import { named } from '../../lib/lazyNamed';

// The bot's face and its bubble stay out of what the app loads first.
const BotText = lazy(named(() => import('./BotText'), 'BotText'));
const TeammateAnswer = lazy(loadTeammateAnswer);

/** One turn of a teammate can answer several messages, and its words are read once. */
const isFirstTold = (notice: ChatNotice, at: number, all: readonly ChatNotice[]) =>
  notice.report !== 'finished' ||
  all.findIndex(
    ({ report, chat, body }) =>
      report === 'finished' && chat === notice.chat && body === notice.body,
  ) === at;

export function ChatNotices({ notices }: { notices: readonly ChatNotice[] }) {
  return (
    <div data-testid="chat-notice" className="flex flex-col gap-3">
      {notices.filter(isFirstTold).map((notice) => {
        const key = `${notice.lead}:${notice.body.slice(0, 40)}`;
        if (notice.row) return <Fragment key={key}>{notice.row}</Fragment>;
        if (notice.from === 'user') return <UserWords key={key} notice={notice} />;
        if (notice.from === 'bot') return <BotWords key={key} notice={notice} />;
        if (notice.chat) return <ChatWords key={key} notice={notice} chat={notice.chat} />;
        return <Notice key={key} notice={notice} />;
      })}
    </div>
  );
}

/* The user's own words, passed on by DROIDEX: the user's bubble, with what
   carried them named above it when that is not plain. */
function UserWords({ notice }: { notice: ChatNotice }) {
  const shown = useContext(ProjectUserWords)?.(notice.body);
  const Bubble = useContext(MessageBubble);
  if (shown) return shown;
  return (
    <div className="flex flex-col items-end gap-1">
      {notice.lead && <span className="pr-1 text-caption text-muted">{notice.lead}</span>}
      <div
        className={`min-w-0 max-w-bubble${Bubble ? '' : ' rounded-lg bg-prompt-bubble px-4 py-2.5 text-prose text-primary'}`}
      >
        {Bubble ? (
          <Bubble from="you">{notice.body}</Bubble>
        ) : (
          <MessageBody text={notice.body} live={false} />
        )}
      </div>
    </div>
  );
}

/* What another chat sent this one. A teammate's answer is a message from it, and
   in a teammate's own conversation so is what any chat asks of it. */
function ChatWords({ notice, chat }: { notice: ChatNotice; chat: string }) {
  const Bubble = useContext(MessageBubble);
  const teammate = useStoreSelector(({ sessions }) =>
    Object.hasOwn(sessions, chat) ? sessions[chat].teammate : undefined,
  );
  const row = <Notice notice={notice} />;
  // Its line says that the user stopped it.
  if (notice.report === 'stopped') return <div data-answer />;
  if (!notice.body) return row;
  if (Bubble && notice.report !== 'failed')
    return (
      <Bubble from="chat" chat={chat} name={notice.lead}>
        {notice.body}
      </Bubble>
    );
  if (!notice.report || !teammate) return row;
  return (
    <div data-answer>
      <LazyBoundary
        loading={
          notice.report === 'failed' ? (
            <div className="h-control-sm" aria-busy="true" />
          ) : (
            <AnswerPlace text={notice.body} />
          )
        }
        error={row}
      >
        <TeammateAnswer notice={notice} teammate={teammate} />
      </LazyBoundary>
    </div>
  );
}

/** The room an answer takes, held until its face and bubble are there. */
function AnswerPlace({ text }: { text: string }) {
  return (
    <div aria-busy="true" className="invisible mx-10 mt-5 max-w-bubble px-3.5 py-2 text-prose">
      <ClampedBlock lines={16} fade="">
        <MessageBody text={text} live={false} />
      </ClampedBlock>
    </div>
  );
}

/* The user's Bot wrote to this chat: a text from it, or a row like any other
   chat's while its face loads. */
function BotWords({ notice }: { notice: ChatNotice }) {
  const Bubble = useContext(MessageBubble);
  if (Bubble) return <Bubble from="users-bot">{notice.body}</Bubble>;
  const row = <Notice notice={{ ...notice, lead: `Message from ${notice.lead}` }} />;
  return (
    <LazyBoundary loading={row} error={row}>
      <BotText text={notice.body} />
    </LazyBoundary>
  );
}

const MARK = <CornerDownRight aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />;

/* What DROIDEX passed on that is not the user's: one row in the transcript's
   step anatomy, naming who spoke with the message's opening beside it. The
   row opens onto the whole message. */
function Notice({ notice }: { notice: ChatNotice }) {
  const [open, setOpen] = useState(false);
  if (!notice.body)
    return (
      <RowLine>
        {notice.mark ?? MARK}
        <RowVerb className={notice.preview ? undefined : 'min-w-0 truncate'}>{notice.lead}</RowVerb>
        {notice.preview && <RowObject title={notice.preview}>{notice.preview}</RowObject>}
      </RowLine>
    );
  return (
    <div>
      <RowToggle
        open={open}
        onToggle={() => {
          setOpen((current) => !current);
        }}
      >
        {notice.mark ?? MARK}
        <RowVerb>{notice.lead}</RowVerb>
        <RowObject>{notice.preview ?? messagePreview(notice.body)}</RowObject>
        <Caret open={open} />
      </RowToggle>
      <RowBody open={open} under={notice.mark ? 'avatar' : 'icon'}>
        <ToolPanel tone="quiet" className="text-prose">
          <MessageBody text={notice.body} live={false} />
        </ToolPanel>
      </RowBody>
    </div>
  );
}

/** The opening of a message as one plain run of text, for the row. */
function messagePreview(text: string): string {
  return text
    .split('\n')
    .map((line) => withoutInlineMarks(line.replace(/^[#>\-*\s]+/, '')))
    .filter(Boolean)
    .slice(0, 4)
    .join(' ');
}

/** Text without Markdown's inline marks. An underscore inside a word is part
    of a name, so it stays. */
function withoutInlineMarks(text: string): string {
  return text.replace(/[`*]|(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g, '');
}
