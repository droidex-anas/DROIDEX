import type { CSSProperties } from 'react';
import { Project } from '@droidex/icons';
import { AgentAvatar } from '../../components/AgentAvatar';
import { ModelIcon } from '../../components/ModelIcon';
import { pixelCreature } from '../../lib/pixelCreature';
import { PROVIDER_MARKS } from '../providers/providerIdentity';
import type { ProjectAgent } from './projectNames';

/**
 * `sm` leads a name in a chat row or a chip, `md` a panel row, `lg` the worker
 * view's title. The radius keeps one ratio to the tile across the sizes.
 */
const SIZES = {
  sm: { box: 18, face: 12.5, badge: 10, radius: 'rounded-xs' },
  md: { box: 20, face: 15, badge: 10, radius: 'rounded-xs' },
  lg: { box: 28, face: 20, badge: 13, radius: 'rounded-sm' },
};
export type AvatarSize = keyof typeof SIZES;

// The clear gap around the harness badge, and between stacked tiles.
const RING_PX = 1.5;

const px = (value: number) => `${String(value)}px`;

function masked(mask: string): CSSProperties {
  return { maskImage: mask, WebkitMaskImage: mask };
}

/** The agent's tile: a worker's creature on a wash of its own colour, the lead's flag on a neutral one. */
function AgentTile({
  agent: { face },
  size,
  style,
}: {
  agent: ProjectAgent;
  size: AvatarSize;
  style?: CSSProperties;
}) {
  const { box, face: inner, radius } = SIZES[size];
  // Faces span whole 2.5px cells, inset on the half pixel, so they stay crisp on a 2x screen.
  const inset = Math.floor(box - inner) / 2;
  const lead = face.kind === 'lead';
  // The tile's alpha is a theme token (index.css), so the wash shows on light and dark alike.
  const wash = lead
    ? undefined
    : `color-mix(in srgb, ${pixelCreature(face.seed).color} var(--agent-tile, 20%), transparent)`;
  return (
    <span
      className={`block shrink-0 ${radius} ${lead ? 'bg-active text-secondary' : ''}`}
      style={{ width: box, height: box, padding: inset, background: wash, ...style }}
    >
      {lead ? (
        <Project className="block" style={{ width: inner, height: inner }} />
      ) : (
        <AgentAvatar seed={face.seed} size={inner} working={face.working} />
      )}
    </span>
  );
}

/**
 * An agent of a Project: a worker is a pixel creature seeded by the Project
 * and the worker, so two workers on one task look different and one worker
 * looks the same everywhere; the lead is the Projects flag. Its harness's
 * mark sits on the tile's bottom-right corner, half outside, in a hole cut
 * from the tile rather than on a fill, so it reads on any surface.
 */
export function ProjectAgentAvatar({
  agent,
  size = 'sm',
}: {
  agent: ProjectAgent;
  size?: AvatarSize;
}) {
  const { box, badge } = SIZES[size];
  const centre = box - badge / 6;
  const hole = badge / 2 + RING_PX;
  const cut = `radial-gradient(circle at ${px(centre)} ${px(centre)}, transparent ${px(hole)}, black ${px(hole + 0.5)})`;
  return (
    <span
      aria-hidden="true"
      className="relative block shrink-0"
      style={{ width: box, height: box }}
    >
      <AgentTile agent={agent} size={size} style={masked(cut)} />
      <span
        className="absolute flex items-center justify-center"
        style={{ width: badge, height: badge, left: centre - badge / 2, top: centre - badge / 2 }}
      >
        <ModelIcon provider={PROVIDER_MARKS[agent.harness]} size={badge} />
      </span>
    </span>
  );
}

/**
 * A task's workers overlapping by a quarter of a tile, later ones on top. A
 * covered tile is cut short of the one above it, and only the topmost shows
 * its harness, since the others' corners lie under it.
 */
export function ProjectAgentStack({
  agents,
  size = 'md',
}: {
  agents: readonly ProjectAgent[];
  size?: AvatarSize;
}) {
  const { box } = SIZES[size];
  const overlap = Math.round(box / 4);
  const edge = box - overlap - RING_PX;
  const covered = masked(`linear-gradient(to right, black ${px(edge)}, transparent ${px(edge)})`);
  return (
    <span aria-hidden="true" className="flex shrink-0 items-center">
      {agents.map((agent, index) =>
        index === agents.length - 1 ? (
          <ProjectAgentAvatar key={agent.key} agent={agent} size={size} />
        ) : (
          <AgentTile
            key={agent.key}
            agent={agent}
            size={size}
            style={{ ...covered, marginRight: -overlap }}
          />
        ),
      )}
    </span>
  );
}
