import { useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CirclePause, Globe } from '@droidex/icons';
import type { BotSnapshot } from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import { setBrowserControl } from '../../../lib/commands';
import { SPRING, TRANSITION } from '../../../lib/motion';
import { resetsWhen } from '../../../lib/usageLimit';
import { Button } from '../../ui/Button';
import { Popover } from '../../ui/Popover';
import { accountName, shareReached } from '../accounts';
import { nameOf } from '../botView';
import { attempt } from './act';
import { ShareControl } from './DelegationSettings';

/** Whether the bot does nothing by itself, though it still answers you. */
export const isHeld = (snapshot: BotSnapshot) =>
  snapshot.paused ||
  shareReached(snapshot) !== undefined ||
  snapshot.home.waiting?.what === 'updates';

/**
 * Over the field for as long as something holds the bot up: why, and the way
 * on. `holdsPage` while you have its browser, which a closed panel would hide.
 */
export function Held({ snapshot, holdsPage }: { snapshot: BotSnapshot; holdsPage: boolean }) {
  const { paused, home, customize, delegation } = snapshot;
  const name = nameOf(snapshot);
  const reached = shareReached(snapshot);
  const news = home.waiting?.what === 'updates' && home.waiting;
  let notice: ReactNode = null;
  if (holdsPage)
    notice = (
      <Notice
        key="page"
        icon={<Globe className="size-icon-lg shrink-0 text-secondary" aria-hidden="true" />}
        title={`You have ${name}’s browser`}
        detail={`${name} can’t see or use it until you give it back.`}
      >
        <Button
          variant="raised"
          shape="round"
          onClick={() => {
            if (home.activeAppSessionId) setBrowserControl(home.activeAppSessionId, false);
          }}
        >
          Give back
        </Button>
      </Notice>
    );
  else if (paused)
    notice = (
      <Notice key="paused" title={`${name} is paused`} detail="It still answers you.">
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
  } else if (news)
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
  icon = <CirclePause className="size-icon-lg shrink-0 text-warning" aria-hidden="true" />,
  title,
  detail,
  children,
}: {
  icon?: ReactNode;
  title: string;
  detail: string;
  /** The way on. */
  children: ReactNode;
}) {
  return (
    <motion.div
      role="status"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0, transition: SPRING.panel }}
      exit={{ opacity: 0, transition: TRANSITION.close }}
      className="mb-2.5 flex items-center gap-3 rounded-2xl bg-elevated py-2.5 pl-4 pr-3"
    >
      {icon}
      <div className="min-w-0 flex-1 text-pretty">
        <p className="text-body-lg text-primary">{title}</p>
        <p className="text-body text-secondary">{detail}</p>
      </div>
      {children}
    </motion.div>
  );
}
