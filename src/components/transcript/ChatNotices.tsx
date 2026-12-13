import { useState } from 'react';
import { ChatText } from '@droidex/icons';
import { MessageBody } from '../MessageBody';
import type { ChatNotice } from './chatNoticeText';
import { Caret, Fold } from './primitives';

export function ChatNotices({ notices }: { notices: readonly ChatNotice[] }) {
  return (
    <div data-testid="chat-notice" className="flex flex-col gap-3">
      {notices.map((notice) =>
        notice.from === 'user' ? (
          <UserWords key={`${notice.lead}:${notice.body.slice(0, 40)}`} notice={notice} />
        ) : !notice.body ? (
          <NoticeLine key={notice.lead} lead={notice.lead} />
        ) : (
          <Notice key={`${notice.lead}:${notice.body.slice(0, 40)}`} notice={notice} />
        ),
      )}
    </div>
  );
}

// A notice this short already shows whole, so it has nothing to fold.
const FOLDS_PAST_CHARS = 120;
const HEAD =
  'flex h-control-sm max-w-full items-center gap-1.5 rounded-sm pl-1 text-left text-label';
// An agent-to-agent project-chat instruction or report: the hairline marks the speaker.
const AGENT_EDGE = 'border-l border-divider-strong';

/* The user's own words, passed on by DROIDEX: the user's bubble, with what
   carried them named above it when that is not plain. */
function UserWords({ notice }: { notice: ChatNotice }) {
  return (
    <div className="flex flex-col items-end gap-1">
      {notice.lead && <span className="pr-1 text-caption text-muted">{notice.lead}</span>}
      <div className="min-w-0 max-w-bubble rounded-xl rounded-br-xs bg-prompt-bubble px-4 py-2.5 text-prose text-primary">
        <MessageBody text={notice.body} live={false} />
      </div>
    </div>
  );
}

function DroidexMark() {
  return (
    <span
      role="img"
      aria-label="From DROIDEX"
      className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-elevated"
    >
      <ChatText className="size-icon-sm text-muted" />
    </span>
  );
}

/* Something happened that the reader only needs to know of, such as a worker
   reporting to the lead: one muted line. */
function NoticeLine({ lead }: { lead: string }) {
  return (
    <div className="flex items-start gap-2 pr-12">
      <DroidexMark />
      <div className={`${HEAD} text-muted`}>
        <span className="truncate">{lead}</span>
      </div>
    </div>
  );
}

/* Who spoke, and a soft bubble a step quieter than the user's that holds two
   lines until the reader opens it. Opened, it reads with the markdown every
   other reply gets. One agent's words to another sit on a hairline instead,
   which marks the speaker. */
function Notice({ notice }: { notice: ChatNotice }) {
  const [unfolded, setUnfolded] = useState(false);
  const toggle = () => {
    setUnfolded((current) => !current);
  };
  const folds = notice.body.includes('\n') || notice.body.length > FOLDS_PAST_CHARS;
  const open = unfolded || !folds;
  const agent = notice.from === 'agent';
  const head = <span className="truncate text-primary">{notice.lead}</span>;
  const shape = agent
    ? `${AGENT_EDGE} pl-3.5 py-0.5`
    : 'rounded-xl rounded-tl-sm bg-surface px-3.5 py-2.5';
  return (
    <div className="flex items-start gap-2 pr-12">
      <DroidexMark />
      <div className="group flex min-w-0 flex-col items-start">
        {folds ? (
          <button type="button" aria-expanded={unfolded} onClick={toggle} className={HEAD}>
            {head}
            <Caret open={unfolded} />
          </button>
        ) : (
          <div className={HEAD}>{head}</div>
        )}
        <div
          className={`relative max-w-full transition-colors duration-quick ease-out ${shape} ${
            open || agent ? '' : 'hover:bg-elevated active:bg-raised'
          }`}
        >
          <Fold
            open={open}
            preview={
              <p className="line-clamp-2 break-words text-prose text-secondary">
                {messagePreview(notice.body)}
              </p>
            }
          >
            <MessageBody text={notice.body} live={false} />
          </Fold>
          {/* The header is the accessible toggle; this gives the pointer the whole
              folded bubble. It stays mounted and keeps `aria-expanded` because the
              feed holds the disclosure a reader clicked in place by that element. */}
          {folds && (
            <button
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              aria-expanded={unfolded}
              onClick={toggle}
              className={`absolute inset-0 ${agent ? '' : 'rounded-xl rounded-tl-sm'} ${
                unfolded ? 'pointer-events-none' : ''
              }`}
            />
          )}
        </div>
      </div>
    </div>
  );
}
/** The opening of a message as one plain run of text, for a folded bubble. */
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
