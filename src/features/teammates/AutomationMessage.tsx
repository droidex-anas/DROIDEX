import type { SessionSummary } from '@droidex/protocol';
import { OpensMark } from '../../components/bots/kit/BotCard';
import { FeedItemView } from '../../components/chat';
import { WorkingIndicator } from '../../components/transcript/primitives';
import { ProseFileLinks } from '../../components/transcript/ProseFileLink';
import { useStoreDispatch } from '../../hooks/useStore';
import { useReply } from './client';
import { useStanding } from './useStanding';

/** One time one of a teammate's automations started. */
export interface Run {
  title: string;
  at: number;
  /** None for one that failed before it had a chat. */
  chat?: SessionSummary;
  /** Why it failed. */
  error?: string | null | undefined;
}

/** What an automation came to, said in the conversation as any message of the teammate. */
export function AutomationMessage({
  run: { title, chat, error },
  before,
}: {
  run: Run;
  /** The run before it, whose answer stays until this one has its own. */
  before: SessionSummary | undefined;
}) {
  const dispatch = useStoreDispatch();
  const { status, says } = useStanding(chat);
  const answer = useReply(status === 'done' ? chat?.appSessionId : undefined);
  // An answer comes a moment after its chat is done.
  const working =
    status === 'running' || status === 'needs-you' || (status === 'done' && answer === undefined);
  const last = useReply(working ? before?.appSessionId : undefined);
  const shown = working && last ? before : chat;
  const text = working ? last : answer;
  let state;
  if (status === 'needs-you') state = <span className="text-warning">Needs you</span>;
  else if (status === 'running' && text) state = <span className="shimmer-text">Working…</span>;
  else if (!chat || status === 'failed') state = <span className="text-danger">didn’t finish</span>;
  else if (!working && !answer) state = says;
  let body;
  if (shown && text)
    body = (
      <ProseFileLinks workspaceRoot={shown.cwd}>
        <FeedItemView
          item={{
            type: 'message',
            key: shown.appSessionId,
            event: {
              id: shown.appSessionId,
              appSessionId: shown.appSessionId,
              sourceSessionId: shown.appSessionId,
              role: 'primary',
              ts: shown.updatedAt,
              kind: 'text',
              text,
            },
          }}
          live={false}
          isFinalResponse
        />
      </ProseFileLinks>
    );
  else if (working)
    body = (
      // Most answers are here before it would be read.
      <div className="cue-enter" style={{ animationDelay: '0.5s' }}>
        <WorkingIndicator />
      </div>
    );
  else if (error) body = <p className="text-pretty px-3.5 text-body text-secondary">{error}</p>;
  const name = (
    <>
      <span className="min-w-0 truncate">{title}</span>
      {state}
    </>
  );
  return (
    <div className="mx-auto w-full max-w-transcript text-caption text-muted">
      {chat ? (
        <button
          type="button"
          onClick={() => {
            dispatch({ type: 'SET_ACTIVE_SESSION', id: chat.appSessionId });
          }}
          className="mb-1 ml-1 flex max-w-full items-center gap-1 rounded-md px-2.5 transition-colors duration-quick ease-out hover:text-primary"
        >
          {name}
          <OpensMark />
        </button>
      ) : (
        <p className="mb-1 ml-1 flex items-center gap-1 px-2.5">{name}</p>
      )}
      {body}
    </div>
  );
}
