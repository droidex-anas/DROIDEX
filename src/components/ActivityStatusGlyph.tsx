import {
  ChatText,
  CircleAlert,
  CircleCheck,
  CircleCheckFilled,
  CircleDashed,
  CircleHalf,
  CirclePause,
  Clock,
  Hierarchy,
  Plan,
  Queued,
  RotateCcw,
  ShieldCheck,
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
// Colour only where the user is needed or something is new: warning while a
// chat is blocked on them, danger for a failure, accent for finished work.
const TONE: Record<GlyphStatus, string> = {
  queued: 'text-muted',
  waiting: 'text-muted',
  working: 'text-primary',
  approval: 'text-warning',
  input: 'text-warning',
  plan: 'text-warning',
  reports: 'text-warning',
  failed: 'text-danger',
  interrupted: 'text-muted',
  reply: 'text-warning',
  review: 'text-accent',
  ship: 'text-accent',
  ready: 'text-muted',
  settled: 'text-success',
};

const ICON: Record<GlyphStatus, IconComponent> = {
  queued: Queued,
  waiting: Clock,
  working: SpinnerIcon,
  approval: ShieldCheck,
  input: ChatText,
  plan: Plan,
  reports: Hierarchy,
  failed: CircleAlert,
  interrupted: CirclePause,
  reply: ChatText,
  review: CircleHalf,
  ship: CircleHalf,
  ready: CircleDashed,
  settled: CircleCheckFilled,
};

/** The mark a status carries, for a badge that names it beside the mark. */
export function activityIcon(status: ActivityStatus): IconComponent {
  return ICON[status];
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
