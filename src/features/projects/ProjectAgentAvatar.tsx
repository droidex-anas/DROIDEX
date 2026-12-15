import type { ReactNode } from 'react';
import { Project } from '@droidex/icons';
import { ModelIcon } from '../../components/ModelIcon';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../providers/providerIdentity';
import type { ProjectAgent } from './projectNames';

/**
 * `sm` leads a name in a chat row or a chip, `md` a panel row, `lg` the worker
 * view's title. `md` draws the mark at the sidebar's chat-row size.
 */
// A clickable tile under the 28px minimum hit area extends it past its edges.
const SIZES = {
  sm: { box: 18, mark: 12, radius: 'rounded-xs', hitArea: 'after:absolute after:-inset-1.5' },
  md: { box: 20, mark: 14, radius: 'rounded-xs', hitArea: 'after:absolute after:-inset-1' },
  lg: { box: 28, mark: 18, radius: 'rounded-sm', hitArea: '' },
};
export type AvatarSize = keyof typeof SIZES;

/**
 * An agent of a Project: a quiet tile holding its harness's mark, or the
 * Projects flag for the lead. Two workers on one harness look alike; their
 * names tell them apart wherever they are shown.
 */
export function ProjectAgentAvatar({
  agent,
  size = 'sm',
}: {
  agent: ProjectAgent;
  size?: AvatarSize;
}) {
  const { box, mark, radius } = SIZES[size];
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center bg-active text-secondary ${radius}`}
      style={{ width: box, height: box }}
    >
      {agent.lead ? (
        <Project className="block" style={{ width: mark, height: mark }} />
      ) : (
        <ModelIcon provider={PROVIDER_MARKS[agent.harness]} size={mark} />
      )}
    </span>
  );
}

/** A mark that is no agent, such as a pull request's or a clock, in an agent's slot, so the words after it line up. */
export function AvatarSlot({ children }: { children: ReactNode }) {
  const { box } = SIZES.sm;
  return (
    <span
      aria-hidden="true"
      className="flex shrink-0 items-center justify-center text-muted"
      style={{ width: box, height: box }}
    >
      {children}
    </span>
  );
}

/** A task's workers side by side; with `onOpen` each tile is a button that opens its worker. */
export function ProjectAgentStack({
  agents,
  size = 'md',
  onOpen,
}: {
  agents: readonly ProjectAgent[];
  size?: AvatarSize;
  onOpen?: (agent: ProjectAgent) => void;
}) {
  const { hitArea, radius } = SIZES[size];
  return (
    <span className="flex shrink-0 items-center gap-1">
      {agents.map((agent) => {
        const avatar = <ProjectAgentAvatar agent={agent} size={size} />;
        if (!onOpen) return <span key={agent.key}>{avatar}</span>;
        return (
          <button
            key={agent.key}
            type="button"
            data-testid="project-worker"
            aria-label={`Open ${agent.name} on ${PROVIDER_LABELS[agent.harness]}`}
            onClick={() => {
              onOpen(agent);
            }}
            className={`relative ${radius} ${hitArea} transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring`}
          >
            {avatar}
          </button>
        );
      })}
    </span>
  );
}
