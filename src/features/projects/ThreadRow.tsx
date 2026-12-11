import { motion } from 'framer-motion';
import { Spinner } from '@droidex/icons';
import { ActivityStatusGlyph } from '../../components/ActivityStatusGlyph';
import { ModelIcon } from '../../components/ModelIcon';
import { AccountMark } from '../providers/AccountMark';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../providers/providerIdentity';
import { INLINE_CARD_DURATION_S } from '../../components/inlineCardMotion';
import { EASE_SMOOTH_OUT } from '../../lib/motion';
import { pauseAnimationsWhenOffscreen } from '../../lib/offscreenAnimations';
import { formatRelativeTime } from '../../lib/time';
import { threadAtRest, type ThreadRow as ThreadRowModel } from './threadBoard';

/* A thread row reads like a chat row in the inbox, because a thread is a chat:
   the same activity mark, the same trailing model mark and time. At rest it is
   one line, its name; while the thread works, waits or asks, a second line
   says what for. A thread another thread started is indented one step per
   level.

   Rows sit in a 12px gutter with 8px of their own, so the mark starts at 20px,
   on the edge the panel's headings and summary share. */

export function ThreadRow({
  row,
  label = row.title,
  now,
  active,
  reduceMotion,
  onOpen,
}: {
  row: ThreadRowModel;
  /** What the row is called where its title would mislead, such as the lead. */
  label?: string;
  now: number;
  active: boolean;
  reduceMotion: boolean;
  onOpen: (appSessionId: string) => void;
}) {
  return (
    <motion.button
      ref={pauseAnimationsWhenOffscreen}
      type="button"
      layout={!reduceMotion}
      layoutId={reduceMotion ? undefined : `thread-row:${row.appSessionId}`}
      transition={{ duration: INLINE_CARD_DURATION_S, ease: EASE_SMOOTH_OUT }}
      data-testid="thread-row"
      data-thread-status={row.status}
      title={row.title}
      aria-current={active ? 'true' : undefined}
      // A queued thread has no chat to open yet; its row says where it is in line.
      disabled={row.status === 'queued'}
      onClick={() => {
        onOpen(row.appSessionId);
      }}
      style={{ paddingLeft: `${String(8 + Math.min(row.depth, 3) * 14)}px` }}
      className={`group flex w-full items-center gap-2.5 rounded-md py-1.5 pr-2 text-left transition-colors ${
        active ? 'bg-active' : 'enabled:hover:bg-elevated/50'
      }`}
    >
      <ThreadMark row={row} />
      <ThreadText row={row} label={label} active={active} />
      <span className="flex shrink-0 items-center gap-2">
        <ThreadIdentity row={row} />
        <span className="w-7 text-right text-caption tabular-nums text-muted">
          {row.updatedAt > 0 ? formatRelativeTime(row.updatedAt, now) : ''}
        </span>
      </span>
    </motion.button>
  );
}

export function ThreadMark({ row }: { row: ThreadRowModel }) {
  return (
    <span className="flex w-3.5 shrink-0 items-center justify-center">
      {row.live ? (
        <Spinner
          aria-label="working"
          className="size-icon-sm text-primary motion-safe:animate-spin-slow"
        />
      ) : (
        <ActivityStatusGlyph status={row.status} />
      )}
    </span>
  );
}

function ThreadText({
  row,
  label,
  active,
}: {
  row: ThreadRowModel;
  label: string;
  active: boolean;
}) {
  return (
    <span className="min-w-0 flex-1">
      <span
        className={`block truncate text-body ${
          active ? 'text-primary' : 'text-secondary group-hover:text-primary'
        }`}
      >
        {label}
      </span>
      {!threadAtRest(row) && (
        <span
          className={`mt-0.5 block truncate text-caption tabular-nums ${
            row.live ? 'shimmer-text font-medium' : 'text-muted'
          }`}
        >
          {row.detail}
        </span>
      )}
    </span>
  );
}

/* The harness mark the chat list uses, so a thread is identified the same way
   its chat is; Droid, the default, wears none there either. */
function ThreadIdentity({ row }: { row: ThreadRowModel }) {
  const harness = row.provider && row.provider !== 'droid' ? row.provider : undefined;
  return (
    <>
      <AccountMark profile={row.droidProfile} />
      {harness && (
        <span role="img" aria-label={`${PROVIDER_LABELS[harness]} agent`} className="shrink-0">
          <ModelIcon provider={PROVIDER_MARKS[harness]} size={14} />
        </span>
      )}
    </>
  );
}
