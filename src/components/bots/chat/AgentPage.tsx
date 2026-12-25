import { useEffect, useState } from 'react';
import { Copy, GitBranch, Globe } from '@droidex/icons';
import type { BotSnapshot, TranscriptEvent } from '@droidex/protocol';
import { bot, useBot } from '../../../features/bot/bot';
import type { BotChat } from '../../../features/bot/chats';
import { shallowEqual, useStoreSelector } from '../../../hooks/useStore';
import { useFollowLatest } from '../../../hooks/useFollowLatest';
import { toast } from '../../../lib/toast';
import { MessageFeed } from '../../MessageFeed';
import { Button } from '../../ui/Button';
import { Row } from '../../ui/Row';
import { OpensMark } from '../kit/BotCard';
import { AgentRow } from '../kit/WorkCards';
import { attempt, whyNot } from './act';
import { AgentSettings, canChange } from './AgentSettings';
import { showPage } from './botUi';
import { agentOf, stopOf, useJobDetail } from './jobs';

const NOTHING_YET: TranscriptEvent[] = [];

/** One agent's own chat, to read along with. Talking to it is the bot's job. */
export function AgentPage({
  id,
  chat,
  snapshot,
}: {
  id: string;
  chat: string;
  snapshot: BotSnapshot;
}) {
  const [failure, setFailure] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  const follow = useFollowLatest(true);
  const detail = useJobDetail(id);
  const child = detail?.children.find((one) => one.chat === chat);
  const job = snapshot.activity.find(({ commitmentId }) => commitmentId === id);
  const view = useBot<BotChat | undefined>((state) => state.chats[chat]);
  const { toolActivity, browsing } = useStoreSelector(
    (state) => ({
      toolActivity: state.toolActivity,
      browsing: chat in state.browsers && Boolean(state.browsers[chat].url),
    }),
    shallowEqual,
  );

  useEffect(() => bot.trackChat(chat), [chat]);
  useEffect(() => {
    setFailure(null);
    bot.readChat(chat).then(
      (page) => {
        if (!page.ok && page.code !== 'stale') setFailure(page.message);
      },
      (error: unknown) => {
        setFailure(whyNot(error));
      },
    );
  }, [chat, reads]);

  const older = view?.nextCursor;
  const changeable = child !== undefined && job !== undefined && canChange(child, job, snapshot);
  return (
    <>
      {child && (
        <div className="shrink-0 pb-1">
          <AgentRow
            agent={agentOf(child, job, snapshot)}
            runsOn={!changeable}
            onStop={job && stopOf(job, child)}
          />
          {changeable && <AgentSettings child={child} snapshot={snapshot} />}
          {child.branch && <Branch name={child.branch} />}
          {browsing && (
            <Row
              icon={<Globe />}
              label="Watch its browser"
              trailing={<OpensMark />}
              onClick={() => {
                showPage({ kind: 'browser', chat });
              }}
              className="px-5"
            />
          )}
        </div>
      )}
      <div
        ref={follow.scrollRef}
        className="bot-agent-feed scrollbar-while-scrolling min-h-0 flex-1 overflow-y-auto px-5 pb-6"
      >
        {failure && (
          <p role="alert" className="flex items-center gap-2 text-body text-secondary">
            <span className="min-w-0 flex-1">{failure}</span>
            <Button
              size="sm"
              onClick={() => {
                setReads(reads + 1);
              }}
            >
              Try again
            </Button>
          </p>
        )}
        {older && (
          <div className="flex justify-center py-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                void attempt(bot.readChat(chat, { before: older }));
              }}
            >
              Show earlier
            </Button>
          </div>
        )}
        {view?.loaded && (
          <MessageFeed
            events={view.rows.length > 0 ? view.rows : NOTHING_YET}
            pending={child?.state === 'running' || child?.state === 'starting'}
            scrollElementRef={follow.scrollRef}
            onListResize={follow.followLatest}
            density={toolActivity.density}
            inlineDiffs={toolActivity.inlineDiffs}
            inProject
          />
        )}
      </div>
    </>
  );
}

/** The branch it works on, there to take to your own terminal. */
function Branch({ name }: { name: string }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(name);
      toast.success('Branch name copied');
    } catch (error) {
      toast.error(whyNot(error));
    }
  };
  return (
    <Row
      icon={<GitBranch />}
      label={name}
      trailing={<Copy aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />}
      title={name}
      aria-label={`Copy the branch name ${name}`}
      onClick={() => {
        void copy();
      }}
      className="px-5"
    />
  );
}
