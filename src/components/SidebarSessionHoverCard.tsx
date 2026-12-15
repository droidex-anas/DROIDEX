import type { ComponentProps } from 'react';
import { FolderOpen, Worktree } from '@droidex/icons';
import type { ProviderKind, ReasoningEffort, SessionActivityStatus } from '@droidex/protocol';
import type { SessionWorkspaceContext } from '../lib/workspaces';
import { reasoningEffortLabel } from '../lib/reasoningEffort';
import { ACTIVITY_LABELS } from '../lib/sidebarActivity';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../features/providers/providerIdentity';
import { activityIcon } from './ActivityStatusGlyph';
import { ModelIcon } from './ModelIcon';
import { Badge } from './ui/Badge';
import { HoverCard, HoverCardFact } from './ui/HoverCard';

const BADGE_TONE: Partial<Record<SessionActivityStatus, ComponentProps<typeof Badge>['tone']>> = {
  approval: 'warning',
  input: 'warning',
  plan: 'warning',
  reports: 'warning',
  interrupted: 'warning',
  ship: 'warning',
  failed: 'danger',
  reply: 'accent',
  review: 'accent',
};

// A sidebar row's card: the full title the row truncates, and where and on
// what the chat runs.
export function SidebarSessionHoverCard({
  provider,
  title,
  timeLabel,
  modelLabel,
  reasoningEffort,
  fastMode,
  activityStatus,
  workspace,
}: {
  provider: ProviderKind;
  title: string;
  timeLabel: string;
  modelLabel: string;
  reasoningEffort: ReasoningEffort | undefined;
  fastMode: boolean;
  activityStatus: SessionActivityStatus;
  workspace: SessionWorkspaceContext;
}) {
  const effort = reasoningEffort && reasoningEffortLabel(reasoningEffort, provider);
  const runsOn = [
    PROVIDER_LABELS[provider],
    modelLabel,
    effort && effort.charAt(0).toUpperCase() + effort.slice(1),
    fastMode && 'Fast',
  ].filter(Boolean);
  // "Recent" and "settled" say nothing the row does not; every other status is
  // worth a word the row has no room for.
  const showsStatus = activityStatus !== 'ready' && activityStatus !== 'settled';
  const facts = [];
  if (workspace.kind !== 'none') {
    facts.push(
      <HoverCardFact key="workspace" icon={<FolderOpen className="size-icon-sm shrink-0" />}>
        {workspace.workspaceName}
      </HoverCardFact>,
    );
  }
  if (workspace.kind === 'worktree') {
    facts.push(
      <HoverCardFact key="worktree" icon={<Worktree className="size-icon-sm shrink-0" />}>
        {workspace.worktreeName}
      </HoverCardFact>,
    );
  }
  if (timeLabel) facts.push(timeLabel);

  return (
    <HoverCard
      icon={<ModelIcon provider={PROVIDER_MARKS[provider]} size={14} />}
      context={runsOn.join(' · ')}
      title={title}
      badge={
        showsStatus ? (
          <Badge tone={BADGE_TONE[activityStatus] ?? 'neutral'} icon={activityIcon(activityStatus)}>
            {ACTIVITY_LABELS[activityStatus]}
          </Badge>
        ) : undefined
      }
      facts={facts}
    />
  );
}
