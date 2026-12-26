import {
  CircleAlert,
  CircleCheck,
  CircleCheckFilled,
  CircleDashed,
  CircleHalf,
  CirclePause,
  Clock,
  Hierarchy,
  Queued,
  RotateCcw,
  Spinner as SpinnerIcon,
  type IconComponent,
} from '@droidex/icons';
import { ACTIVITY_LABELS, type ActivityStatus } from '../lib/sidebarActivity';
import { Spinner } from './ui/Spinner';

export type GlyphStatus = ActivityStatus | 'queued' | 'waiting';
const LABELS: Record<GlyphStatus, string> = {
  ...ACTIVITY_LABELS,
  queued: 'Queued',
  waiting: 'Waiting',
};

// The agent asked for something, and the chat does not move until the user answers.
const ASKING = ['approval', 'input', 'plan', 'reply'] as const;
type AskingStatus = (typeof ASKING)[number];

export function asksUser(status: GlyphStatus): status is AskingStatus {
  return (ASKING as readonly GlyphStatus[]).includes(status);
}

type IconStatus = Exclude<GlyphStatus, AskingStatus>;

// Colour only where the user is needed or something is new.
const TONE: Record<IconStatus, string> = {
  queued: 'text-muted',
  waiting: 'text-muted',
  working: 'text-primary',
  reports: 'text-warning',
  failed: 'text-danger',
  interrupted: 'text-muted',
  review: 'text-link',
  ship: 'text-accent',
  ready: 'text-muted',
  settled: 'text-success',
};

const ICON: Record<IconStatus, IconComponent> = {
  queued: Queued,
  waiting: Clock,
  working: SpinnerIcon,
  reports: Hierarchy,
  failed: CircleAlert,
  interrupted: CirclePause,
  review: CircleHalf,
  ship: CircleHalf,
  ready: CircleDashed,
  settled: CircleCheckFilled,
};

/** The icon a status carries, for a badge that names it. One that asks the user has none. */
export function activityIcon(status: ActivityStatus): IconComponent | undefined {
  return asksUser(status) ? undefined : ICON[status];
}

/** Yellow while a chat asks the user for something, blue for a reply they have not read. */
export function StateDot({
  asking,
  label,
  className = '',
}: {
  asking: boolean;
  label?: string | undefined;
  className?: string;
}) {
  return (
    <span className={`flex shrink-0 justify-center ${className}`}>
      <span
        {...(label && { role: 'img', 'aria-label': label })}
        className={`size-1.5 rounded-full ${asking ? 'bg-asking' : 'bg-presence-blue'}`}
      />
    </span>
  );
}

export function ActivityStatusGlyph({
  status,
  className = '',
  decorative = false,
}: {
  status: GlyphStatus;
  className?: string;
  // Skip the announcement when the adjacent label already names the status.
  decorative?: boolean;
}) {
  const label = decorative ? undefined : LABELS[status];
  if (asksUser(status))
    return <StateDot asking label={label} className={`w-icon-sm ${className}`} />;
  const look = `size-icon-sm shrink-0 ${TONE[status]} ${className}`;
  if (status === 'working')
    return <Spinner aria-label={label} className={`${look} motion-safe:animate-spin-slow`} />;
  const Icon = ICON[status];
  return <Icon aria-label={label} className={look} />;
}

export function ActivityToggleGlyph({ settled }: { settled: boolean }) {
  const Icon = settled ? RotateCcw : CircleCheck;
  return <Icon className="size-icon-sm shrink-0" />;
}
