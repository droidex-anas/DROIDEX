// One status language for everything a bot shows: a chat line, a card row, a
// child chat, a check. The contract's own states map onto it here, once.

import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { BotCommitmentStatus, BotEvidenceState } from '@droidex/protocol';
import {
  Circle,
  CircleAlertFilled,
  CircleCheckFilled,
  CirclePause,
  CircleX,
  Clock,
  Spinner,
  type IconComponent,
} from '@droidex/icons';
import { SPRING, TRANSITION } from '../../../lib/motion';
import { StateDot } from '../../ActivityStatusGlyph';
import { cn } from '../../ui/cn';
import type { CheckState, ChildState } from './contract';

export type BotStatus =
  | 'todo'
  | 'running'
  | 'waiting'
  | 'needs-you'
  | 'paused'
  | 'done'
  | 'failed'
  | 'stopped';

export type StatusTone = 'neutral' | 'success' | 'warning' | 'danger';

export const STATUS: Record<
  BotStatus,
  { label: string; icon: IconComponent | null; className: string; tone: StatusTone }
> = {
  todo: { label: 'Not started', icon: Circle, className: 'text-muted/60', tone: 'neutral' },
  running: {
    label: 'Working',
    icon: Spinner,
    className: 'animate-spin text-secondary',
    tone: 'neutral',
  },
  waiting: { label: 'Waiting', icon: Clock, className: 'text-muted', tone: 'neutral' },
  // The yellow dot a waiting chat has in the sidebar.
  'needs-you': { label: 'Needs you', icon: null, className: '', tone: 'warning' },
  paused: { label: 'Paused', icon: CirclePause, className: 'text-muted', tone: 'neutral' },
  done: { label: 'Done', icon: CircleCheckFilled, className: 'text-success', tone: 'success' },
  failed: { label: 'Failed', icon: CircleAlertFilled, className: 'text-danger', tone: 'danger' },
  stopped: { label: 'Stopped', icon: CircleX, className: 'text-muted', tone: 'neutral' },
};

export const COMMITMENT_STATUS: Record<BotCommitmentStatus, BotStatus> = {
  waiting: 'waiting',
  ready: 'todo',
  running: 'running',
  'needs-user': 'needs-you',
  paused: 'paused',
  verified: 'done',
  failed: 'failed',
  cancelled: 'stopped',
};

export const CHILD_STATUS: Record<ChildState, BotStatus> = {
  starting: 'running',
  running: 'running',
  waiting: 'waiting',
  idle: 'done',
  finished: 'done',
  stopped: 'stopped',
  failed: 'failed',
};

export const EVIDENCE_STATUS: Record<BotEvidenceState, BotStatus> = {
  verified: 'done',
  stale: 'waiting',
  missing: 'todo',
};

export const CHECK_STATUS: Record<CheckState, BotStatus> = {
  passed: 'done',
  failed: 'failed',
  pending: 'running',
  unknown: 'waiting',
};

/**
 * A status as its 16px icon. It names itself unless a word beside it already
 * does, and a change of status pops the new icon in where the old one was.
 */
export function StatusIcon({
  status,
  labelled = false,
  className,
}: {
  status: BotStatus;
  /** The row already says the status in words. */
  labelled?: boolean;
  className?: string;
}) {
  const { icon: Icon, label, className: tone } = STATUS[status];
  return (
    <span
      className={cn('relative flex size-icon-md shrink-0', className)}
      role={labelled ? undefined : 'img'}
      aria-label={labelled ? undefined : label}
      aria-hidden={labelled || undefined}
    >
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={status}
          initial={{ opacity: 0, scale: 0.5 }}
          animate={{ opacity: 1, scale: 1, transition: SPRING.press }}
          exit={{ opacity: 0, transition: TRANSITION.close }}
          className="flex"
        >
          {Icon ? (
            <Icon className={cn('size-icon-md', tone)} aria-hidden="true" />
          ) : (
            <StateDot asking className="size-icon-md items-center" />
          )}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

const NOTE_TONE: Record<StatusTone, string> = {
  neutral: 'text-muted',
  success: 'text-muted',
  warning: 'text-warning',
  danger: 'text-danger',
};

/** A few words on a status. Only the ones that want something from you take a colour. */
export function StatusNote({ status, children }: { status: BotStatus; children: ReactNode }) {
  return (
    <span className={cn('shrink-0 text-body', NOTE_TONE[STATUS[status].tone])}>{children}</span>
  );
}
