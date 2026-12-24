import { Fragment, lazy, useContext, useState } from 'react';
import { ChatText } from '@droidex/icons';
import { ProjectUserWords } from '../../features/projects/projectUserWords';
import { useBotStatus } from '../bots/botStatus';
import { MessageBody } from '../MessageBody';
import { LazyBoundary } from '../ui/LazyBoundary';
import type { ChatNotice } from './chatNoticeText';
import { Caret } from './primitives';
import { RowBody, RowLine, RowObject, RowToggle, RowVerb, ToolPanel } from './row';

// The bot's face and its bubble stay out of what the app loads first.
const BotText = lazy(() => import('./BotText').then((module) => ({ default: module.BotText })));

export function ChatNotices({ notices }: { notices: readonly ChatNotice[] }) {
  return (
    <div data-testid="chat-notice" className="flex flex-col gap-3">
      {notices.map((notice) => {
        const key = `${notice.lead}:${notice.body.slice(0, 40)}`;
        if (notice.row) return <Fragment key={key}>{notice.row}</Fragment>;
        if (notice.from === 'user') return <UserWords key={key} notice={notice} />;
        if (notice.from === 'bot') return <BotWords key={key} notice={notice} />;
        return <Notice key={key} notice={notice} />;
      })}
    </div>
  );
}

/* The user's own words, passed on by DROIDEX: the user's bubble, with what
   carried them named above it when that is not plain. */
function UserWords({ notice }: { notice: ChatNotice }) {
  const shown = useContext(ProjectUserWords)?.(notice.body);
  if (shown) return shown;
  return (
    <div className="flex flex-col items-end gap-1">
      {notice.lead && <span className="pr-1 text-caption text-muted">{notice.lead}</span>}
      <div className="min-w-0 max-w-bubble rounded-lg bg-prompt-bubble px-4 py-2.5 text-prose text-primary">
        <MessageBody text={notice.body} live={false} />
      </div>
    </div>
  );
}

/* The user's Bot wrote to this chat: a text from it, or a row like any other
   chat's while its face loads and where no Bot runs. */
function BotWords({ notice }: { notice: ChatNotice }) {
  const { on } = useBotStatus();
  const row = <Notice notice={{ ...notice, lead: `Message from ${notice.lead}` }} />;
  if (!on) return row;
  return (
    <LazyBoundary loading={row} error={row}>
      <BotText name={notice.lead} text={notice.body} />
    </LazyBoundary>
  );
}

const MARK = <ChatText aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />;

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
