import { useId } from 'react';
import type { BotFaceExtra, BotHeadExtra, BotLook, BotMood, BotShape } from '@droidex/protocol';
import type { EyePose } from './BotEyes';
import { EYE_Y, svg } from './botGeometry';
import './bots.css';

// The bot as an icon: its own outline, what it wears and its eyes, in the line
// and weight of the icons around it. Drawn on the avatar's 48-unit grid.

/** Room around the grid, so a round body is no larger than its neighbours. */
const VIEW = '-2.5 -2 53 53';
/** @droidex/icons' 1.75 on a 24-unit grid, in this view. */
const LINE = 3.8;
const CENTRE = 24;

// The plush bodies with their lobes a little deeper, or they would all read as circles.
const RADIUS: Record<BotShape, (angle: number) => number> = {
  bloom: (angle) => 19 + 1.9 * Math.cos(6 * angle),
  orb: () => 19.5,
  clover: (angle) => 18.6 + 2.7 * Math.cos(4 * angle + Math.PI),
  peak: (angle) => 18.6 + 2.5 * Math.cos(3 * angle + 1.5 * Math.PI),
  cloud: (angle) => 18.8 + 2.2 * Math.cos(5 * angle + Math.PI / 2),
  pebble: (angle) => 18.6 + 2.5 * Math.cos(2 * angle - 0.6) + 0.8 * Math.cos(3 * angle),
};

function outline(shape: BotShape): string {
  const points = Array.from({ length: 72 }, (_, index) => {
    const angle = (index / 72) * Math.PI * 2;
    const radius = RADIUS[shape](angle);
    const x = CENTRE + radius * Math.cos(angle);
    const y = CENTRE + radius * Math.sin(angle);
    return `${x.toFixed(1)} ${y.toFixed(1)}`;
  });
  return `M${points.join('L')}Z`;
}

const BEAD = {
  bean: { rx: 2.5, ry: 3.9 },
  dot: { rx: 2.6, ry: 2.6 },
  round: { rx: 3, ry: 3.2 },
  wide: { rx: 2.6, ry: 3.6 },
};

const POSE: Partial<Record<BotMood, EyePose>> = {
  done: 'happy',
  asleep: 'closed',
  stuck: 'squeeze',
};

/** How the bot is doing, told by its face alone: see "The bot as an icon" in bots.css. */
export function BotGlyph({ look, mood }: { look: BotLook; mood: BotMood }) {
  const id = useId();
  const body = outline(look.shape);
  const top = CENTRE - RADIUS[look.shape](1.5 * Math.PI);
  const pose = POSE[mood] ?? 'open';
  return (
    <svg
      viewBox={VIEW}
      className="bot-glyph size-icon-md"
      data-mood={mood}
      fill="none"
      stroke="currentColor"
      strokeWidth={LINE}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <clipPath id={`${id}in`}>
        <path d={body} />
      </clipPath>
      <clipPath id={`${id}out`}>
        <path d={`M-24-24H72V72H-24Z${body}`} clipRule="evenodd" />
      </clipPath>
      <g className="bot-glyph-body">
        <path d={body} />
        {look.head && <Worn head={look.head} top={top} id={id} />}
        <g className="bot-glyph-face">
          <g className="bot-glyph-eyes">
            {(look.eyes === 'wide' ? [16.5, 31.5] : [17.8, 30.2]).map((x, index) => (
              <Eye key={x} x={x} side={index === 0 ? -1 : 1} pose={pose} look={look} />
            ))}
          </g>
          {look.face && look.face !== 'blush' && <Glasses face={look.face} />}
        </g>
      </g>
    </svg>
  );
}

function Eye({ x, side, pose, look }: { x: number; side: -1 | 1; pose: EyePose; look: BotLook }) {
  switch (pose) {
    case 'happy':
      return <path d={svg`M${x - 2.9} ${EYE_Y + 1.6}q2.9-4.4 5.8 0`} strokeWidth={3} />;
    case 'closed':
      return <path d={svg`M${x - 2.9} ${EYE_Y + 0.4}q2.9 2.8 5.8 0`} strokeWidth={3} />;
    case 'squeeze':
      return (
        <path
          d={svg`M${x + side * 2.4} ${EYE_Y - 2.6}l${-side * 4.2} 2.6l${side * 4.2} 2.6`}
          strokeWidth={3}
        />
      );
    case 'open':
      if (look.eyes === 'sleepy') return <path d={svg`M${x - 2.4} ${EYE_Y + 0.6}h4.8`} />;
      return (
        <ellipse
          cx={x}
          cy={EYE_Y}
          {...(look.face && look.face !== 'blush' ? BEAD.dot : BEAD[look.eyes])}
          fill="currentColor"
          stroke="none"
        />
      );
  }
}

/** Lines that end at the body's own outline: hats fold inside it, ears grow from behind it. */
function Worn({ head, top, id }: { head: BotHeadExtra; top: number; id: string }) {
  const inside = `url(#${id}in)`;
  const outside = `url(#${id}out)`;
  switch (head) {
    case 'bunny-ears':
      return (
        <g clipPath={outside}>
          <ellipse
            cx={17}
            cy={top - 3.5}
            rx={3.9}
            ry={8.5}
            transform={svg`rotate(-13 17 ${top + 4})`}
          />
          <ellipse
            cx={31}
            cy={top - 3.5}
            rx={3.9}
            ry={8.5}
            transform={svg`rotate(13 31 ${top + 4})`}
          />
        </g>
      );
    case 'cat-ears':
      return (
        <g clipPath={outside}>
          <path d={svg`M9 ${top + 12}L11.5 ${top - 5}L23 ${top + 4}`} />
          <path d={svg`M39 ${top + 12}L36.5 ${top - 5}L25 ${top + 4}`} />
        </g>
      );
    case 'antenna':
      return (
        <>
          <path d={svg`M24 ${top}v-3.5`} />
          <circle cx={24} cy={top - 6.5} r={2.6} fill="currentColor" stroke="none" />
        </>
      );
    case 'sprout':
      return (
        <path
          d={svg`M24 ${top}v-3.4m0 0c-1-3.4-4-4.4-7-3.4c1 3 4 4.2 7 3.4zm0 0c1-3.4 4-4.4 7-3.4c-1 3-4 4.2-7 3.4z`}
          strokeWidth={3}
        />
      );
    case 'beanie':
      return (
        <>
          <path clipPath={inside} d={svg`M0 ${top + 9.5}H48`} />
          <circle cx={24} cy={top - 3.4} r={2.8} fill="currentColor" stroke="none" />
        </>
      );
    case 'santa-hat':
      return (
        <>
          <path clipPath={inside} d={svg`M0 ${top + 9.5}H48`} />
          <path d={svg`M21 ${top + 0.5}C22.5 ${top - 5} 28 ${top - 7} 32.5 ${top - 4}`} />
          <circle cx={34.5} cy={top - 1.6} r={3.1} fill="currentColor" stroke="none" />
        </>
      );
    case 'cap':
      return (
        <>
          <path clipPath={inside} d={svg`M0 ${top + 9}H48`} />
          <path d={svg`M36 ${top + 9}h7`} />
        </>
      );
    case 'headphones':
      return (
        <g fill="currentColor">
          <rect x={1.6} y={19} width={3.6} height={10} rx={1.8} />
          <rect x={42.8} y={19} width={3.6} height={10} rx={1.8} />
        </g>
      );
  }
}

function Glasses({ face }: { face: Exclude<BotFaceExtra, 'blush'> }) {
  const corner = face === 'round-glasses' ? 5.8 : 2;
  return (
    <g strokeWidth={2.4}>
      <rect x={12} y={EYE_Y - 5.8} width={11.6} height={11.6} rx={corner} />
      <rect x={24.4} y={EYE_Y - 5.8} width={11.6} height={11.6} rx={corner} />
    </g>
  );
}
