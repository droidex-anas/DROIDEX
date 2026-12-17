import {
  CircleAlert,
  CircleCheck,
  CircleCheckFilled,
  CircleDashed,
  CircleDot,
  CircleHalf,
  CirclePause,
  Clock,
  Plan,
  Queued,
  RotateCcw,
  type IconComponent,
} from '@droidex/icons';
import type { SessionActivityStatus } from '@droidex/protocol';
import { ACTIVITY_LABELS } from '../lib/sidebarActivity';

export type GlyphStatus = SessionActivityStatus | 'queued' | 'waiting';
const LABELS: Record<GlyphStatus, string> = {
  ...ACTIVITY_LABELS,
  queued: 'Queued',
  waiting: 'Waiting',
};
const TONE: Record<GlyphStatus, string> = {
  queued: 'text-muted',
  waiting: 'text-muted',
  working: 'text-primary',
  approval: 'text-warning',
  input: 'text-warning',
  plan: 'text-warning',
  reports: 'text-warning',
  failed: 'text-danger',
  interrupted: 'text-warning',
  reply: 'text-accent',
  review: 'text-accent',
  ship: 'text-warning',
  ready: 'text-muted',
  settled: 'text-success',
};

const ICON: Record<GlyphStatus, IconComponent> = {
  queued: Queued,
  waiting: Clock,
  working: CircleDot,
  approval: Clock,
  input: Clock,
  plan: Plan,
  reports: Clock,
  failed: CircleAlert,
  interrupted: CirclePause,
  reply: CircleHalf,
  review: CircleHalf,
  ship: CircleHalf,
  ready: CircleDashed,
  settled: CircleCheckFilled,
};

/** The mark a status carries, for a badge that names it beside the mark. */
export function activityIcon(status: SessionActivityStatus): IconComponent {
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
  const Icon = ICON[status];
  return (
    <Icon
      aria-label={decorative ? undefined : LABELS[status]}
      className={`size-icon-sm shrink-0 ${TONE[status]} ${className}`}
    />
  );
}

export function ActivityToggleGlyph({ settled }: { settled: boolean }) {
  const Icon = settled ? RotateCcw : CircleCheck;
  return <Icon className="size-icon-sm shrink-0" />;
}
