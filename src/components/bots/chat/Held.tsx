import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CirclePause, Globe } from '@droidex/icons';
import type { BotSnapshot } from '@droidex/protocol';
import { bot, useBot } from '../../../features/bot/bot';
import { SPRING, TRANSITION } from '../../../lib/motion';
import { resetsWhen } from '../../../lib/usageLimit';
import { Button } from '../../ui/Button';
import { Popover } from '../../ui/Popover';
import { accountName, shareReached, signedIn } from '../accounts';
import { nameOf } from '../botView';
import { HOME_AGENTS } from '../kit/botAgents';
import { attempt } from './act';
import { setPanel } from './botUi';
import { handBackPage } from './pageControl';
import { ShareControl } from './DelegationSettings';

/** No agent it can run on is signed in. */
const isAlone = ({ customize }: BotSnapshot) =>
  customize.length > 0 && !HOME_AGENTS.some((agent) => signedIn(customize, agent).length > 0);

/** Whether something keeps the bot from its work. */
export const isHeld = (snapshot: BotSnapshot) =>
  snapshot.paused ||
  shareReached(snapshot) !== undefined ||
  snapshot.home.waiting?.what === 'updates' ||
  isAlone(snapshot);

/**
 * Over the field for as long as something holds the bot up: why, and the way
 * on. `holdsPage` while you have its browser, which a closed panel would hide.
 */
export function Held({ snapshot, holdsPage }: { snapshot: BotSnapshot; holdsPage: boolean }) {
  const { paused, home, customize, delegation } = snapshot;
  const name = nameOf(snapshot);
  const reached = shareReached(snapshot);
  const news = home.waiting?.what === 'updates' && home.waiting;
  // Its last turn failed: the chat ends with why, and it tries again by itself.
  const failure = useBot(({ homeMessages }) => {
    const last = homeMessages.at(-1);
    return news && last?.kind === 'notice' && last.text === news.reason ? last : null;
  });
  let notice: ReactNode = null;
  if (holdsPage)
    notice = (
      <Notice
        key="page"
        icon={<Globe className="size-icon-md shrink-0 text-secondary" aria-hidden="true" />}
        title={`You have ${name}’s browser`}
        detail={`${name} can’t see or use it until you hand it back.`}
      >
        <Button
          variant="raised"
          shape="round"
          onClick={() => {
            if (home.activeAppSessionId) handBackPage(home.activeAppSessionId);
          }}
        >
          Hand back
        </Button>
      </Notice>
    );
  else if (paused)
    notice = (
      <Notice
        key="paused"
        title={`${name} is paused`}
        detail={home.waiting?.what === 'all' ? 'Its own work is on hold.' : 'It still answers you.'}
      >
        <Button
          variant="raised"
          shape="round"
          onClick={() => {
            void attempt(bot.resume());
          }}
        >
          Resume
        </Button>
      </Notice>
    );
  else if (reached) {
    const { login, resetsAt } = reached;
    const again = resetsAt === undefined ? '' : `, and goes on ${resetsWhen(resetsAt, Date.now())}`;
    notice = (
      <Notice
        key="share"
        title={`${name} stopped at ${String(delegation.quotaShare)}% of ${accountName(customize, login)}, the limit you set`}
        detail={
          news ? 'It has news for you. Text it to hear it now.' : `It still answers you${again}.`
        }
      >
        <ChangeLimit quotaShare={delegation.quotaShare} />
      </Notice>
    );
  } else if (isAlone(snapshot)) notice = <NobodyToThinkWith key="alone" name={name} />;
  // Asking again would only meet the same limit.
  else if (news && failure?.limit)
    notice = (
      <Notice
        key="limit"
        title={`${name} is out of usage for now`}
        detail={`It goes on ${resetsWhen(news.until, Date.now())}.`}
      />
    );
  else if (news && failure)
    notice = (
      <Notice
        key="failed"
        title={`${name} stopped before it was done`}
        detail={`It tries again ${resetsWhen(news.until, Date.now())}.`}
      >
        <Button
          variant="raised"
          shape="round"
          onClick={() => {
            void attempt(bot.sendHomeMessage('Try again.'));
          }}
        >
          Try now
        </Button>
      </Notice>
    );
  else if (news)
    notice = (
      <Notice key="news" title={`${name} has news for you`} detail={news.reason}>
        <Button
          variant="raised"
          shape="round"
          onClick={() => {
            void attempt(bot.sendHomeMessage('What’s new?'));
          }}
        >
          Hear it now
        </Button>
      </Notice>
    );
  return <AnimatePresence initial={false}>{notice}</AnimatePresence>;
}

/** Texts wait here until an agent the bot can run on is signed in. */
function NobodyToThinkWith({ name }: { name: string }) {
  // You sign in elsewhere, so it looks again when you come back.
  useEffect(() => {
    const look = () => {
      bot.open().catch(() => undefined);
    };
    window.addEventListener('focus', look);
    return () => {
      window.removeEventListener('focus', look);
    };
  }, []);
  return (
    <Notice
      title={`${name} has nothing to think with yet`}
      detail="Sign in to Codex, Claude Code or Droid, and it answers you."
    >
      <Button
        variant="raised"
        shape="round"
        onClick={() => {
          setPanel({ open: true, tab: 'customize', page: { kind: 'about' } });
        }}
      >
        See agents
      </Button>
    </Notice>
  );
}

function ChangeLimit({ quotaShare }: { quotaShare: number }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        ref={anchor}
        variant="raised"
        shape="round"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen((shown) => !shown);
        }}
      >
        Change limit
      </Button>
      <Popover
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={anchor}
        label="Share of your plans"
        placement="top-end"
      >
        <div className="w-72 px-4 py-3">
          <h3 className="pb-3 text-label text-secondary">Share of your plans</h3>
          <ShareControl quotaShare={quotaShare} />
        </div>
      </Popover>
    </>
  );
}

function Notice({
  icon = <CirclePause className="size-icon-md shrink-0 text-warning" aria-hidden="true" />,
  title,
  detail,
  children,
}: {
  icon?: ReactNode;
  title: string;
  detail: string;
  /** The way on, unless it goes on by itself. */
  children?: ReactNode;
}) {
  return (
    <motion.div
      role="status"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0, transition: SPRING.panel }}
      exit={{ opacity: 0, transition: TRANSITION.close }}
      className="bot-field mb-2.5 flex items-center gap-3 bg-elevated py-2.5 pl-4 pr-3"
    >
      {icon}
      <div className="min-w-0 flex-1 text-pretty">
        <p className="text-prose text-primary">{title}</p>
        <p className="text-body text-secondary">{detail}</p>
      </div>
      {children}
    </motion.div>
  );
}
