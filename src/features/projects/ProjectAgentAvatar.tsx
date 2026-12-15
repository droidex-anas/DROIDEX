import type { CSSProperties } from 'react';
import { Project } from '@droidex/icons';
import { AgentAvatar } from '../../components/AgentAvatar';
import { ModelIcon } from '../../components/ModelIcon';
import { PROVIDER_MARKS } from '../providers/providerIdentity';
import type { ProjectAgent } from './projectNames';

/** `sm` leads a name in a chat row or a chip, `md` a panel row, `lg` the worker view's header. */
const SIZES = {
  sm: { box: 16, badge: 9 },
  md: { box: 20, badge: 10 },
  lg: { box: 28, badge: 13 },
};
export type AvatarSize = keyof typeof SIZES;

// The clear gap around the harness badge, so it reads on whatever is behind.
const RING_PX = 1.5;

/**
 * An agent of a Project: a worker is a pixel creature seeded by the Project
 * and the worker, so two workers on one task look different and one worker
 * looks the same everywhere; the lead is the Projects flag on a round tile.
 * Its harness's mark sits in the bottom-right corner, cut out of the face
 * rather than drawn on a fill, so it reads on any surface.
 */
export function ProjectAgentAvatar({
  agent: { face, harness },
  size = 'sm',
}: {
  agent: ProjectAgent;
  size?: AvatarSize;
}) {
  const { box, badge } = SIZES[size];
  const centre = box - badge / 2 + 1;
  const hole = badge / 2 + RING_PX;
  const cut = `radial-gradient(circle at ${String(centre)}px ${String(centre)}px, transparent ${String(hole)}px, black ${String(hole + 0.5)}px)`;
  const faceStyle: CSSProperties = {
    width: box,
    height: box,
    maskImage: cut,
    WebkitMaskImage: cut,
  };
  return (
    <span
      aria-hidden="true"
      className="relative block shrink-0"
      style={{ width: box, height: box }}
    >
      <span className="block" style={faceStyle}>
        {face.kind === 'lead' ? (
          <span className="flex size-full items-center justify-center rounded-full bg-active text-secondary">
            <Project style={{ width: box * 0.6, height: box * 0.6 }} />
          </span>
        ) : (
          <AgentAvatar seed={face.seed} size={box} working={face.working} />
        )}
      </span>
      <span
        className="absolute flex items-center justify-center"
        style={{ width: badge, height: badge, left: centre - badge / 2, top: centre - badge / 2 }}
      >
        <ModelIcon provider={PROVIDER_MARKS[harness]} size={badge} />
      </span>
    </span>
  );
}

/** A task's workers side by side. Pixel faces have no outline, so they keep a hair apart rather than overlap. */
export function ProjectAgentStack({
  agents,
  size = 'md',
}: {
  agents: readonly ProjectAgent[];
  size?: AvatarSize;
}) {
  return (
    <span aria-hidden="true" className="flex shrink-0 items-center gap-0.5">
      {agents.map((agent) => (
        <ProjectAgentAvatar key={agent.key} agent={agent} size={size} />
      ))}
    </span>
  );
}
