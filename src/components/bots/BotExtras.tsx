import type { BotEyes, BotFaceExtra, BotHeadExtra } from '@droidex/protocol';
import { EYE_Y, eyeCentres, svg } from './botGeometry';

// Extras are drawn on the same 48-unit grid as the body, in the bot's own
// colour (--bot-hue), a deeper step of it (--bot-hue-deep) or eye ink. Head
// extras sit on `top`, the top of the head, and may rise above the grid.

const INK = 'var(--bot-ink)';
const HUE = 'var(--bot-hue)';
const DEEP = 'var(--bot-hue-deep)';

/** Ears grow from behind the head, so they are drawn before the body. */
export function BotHeadBack({ head, top }: { head: BotHeadExtra | null; top: number }) {
  if (head === 'cat-ears') {
    return (
      <g strokeLinejoin="round">
        <path
          d={svg`M11 ${top + 10}L12.5 ${top - 6}L23 ${top + 3}Z`}
          fill={HUE}
          stroke={HUE}
          strokeWidth={2}
        />
        <path
          d={svg`M37 ${top + 10}L35.5 ${top - 6}L25 ${top + 3}Z`}
          fill={HUE}
          stroke={HUE}
          strokeWidth={2}
        />
        <path d={svg`M13.4 ${top + 5}L14.1 ${top - 2.4}L19.4 ${top + 2.6}Z`} fill={DEEP} />
        <path d={svg`M34.6 ${top + 5}L33.9 ${top - 2.4}L28.6 ${top + 2.6}Z`} fill={DEEP} />
      </g>
    );
  }
  if (head === 'bunny-ears') {
    return (
      <g>
        <g transform={svg`rotate(-12 18.5 ${top + 4})`}>
          <ellipse cx={18.5} cy={top - 5} rx={3.8} ry={9.5} fill={HUE} />
          <ellipse cx={18.5} cy={top - 4} rx={1.7} ry={6.4} fill={DEEP} />
        </g>
        <g transform={svg`rotate(12 29.5 ${top + 4})`}>
          <ellipse cx={29.5} cy={top - 5} rx={3.8} ry={9.5} fill={HUE} />
          <ellipse cx={29.5} cy={top - 4} rx={1.7} ry={6.4} fill={DEEP} />
        </g>
      </g>
    );
  }
  return null;
}

/** Hats, antennae and headphones sit over the head. */
export function BotHeadFront({ head, top }: { head: BotHeadExtra | null; top: number }) {
  switch (head) {
    case 'antenna':
      return (
        <g className="bot-stalk" style={{ transformOrigin: svg`24px ${top + 1.5}px` }}>
          <path
            d={svg`M24 ${top + 1.5}V${top - 5.6}`}
            stroke={INK}
            strokeWidth={1.6}
            strokeLinecap="round"
          />
          <circle cx={24} cy={top - 7.6} r={2.5} fill={DEEP} />
        </g>
      );
    case 'sprout':
      return (
        <g className="bot-stalk" style={{ transformOrigin: svg`24px ${top + 1.5}px` }}>
          <path
            d={svg`M24 ${top + 1.5}q-.6-3 .4-5.8`}
            stroke={DEEP}
            strokeWidth={1.6}
            strokeLinecap="round"
            fill="none"
          />
          <path
            d={svg`M24.3 ${top - 3.8}c-1.4-3.6-5.4-4-7-2.6c1.2 2.8 4.4 3.8 7 2.6z`}
            fill={DEEP}
          />
          <path
            d={svg`M24.5 ${top - 4.4}c1-3.4 4.6-4.6 6.6-3.4c-.8 2.8-3.8 4.2-6.6 3.4z`}
            fill={DEEP}
          />
        </g>
      );
    case 'beanie':
      return (
        <g>
          <path
            d={svg`M11.5 ${top + 8}C11.5 ${top - 6} 36.5 ${top - 6} 36.5 ${top + 8}Z`}
            fill={DEEP}
          />
          <rect x={10.5} y={top + 5.5} width={27} height={5} rx={2.5} fill={DEEP} />
          <rect x={10.5} y={top + 5.5} width={27} height={5} rx={2.5} fill={INK} opacity={0.2} />
          <circle cx={24} cy={top - 4.6} r={2.8} fill={DEEP} />
        </g>
      );
    case 'cap':
      return (
        <g>
          <path d={svg`M33 ${top + 4.4}h7.6a2.2 2.2 0 0 1 0 4.4H33z`} fill={DEEP} />
          <path d={svg`M33 ${top + 4.4}h7.6a2.2 2.2 0 0 1 0 4.4H33z`} fill={INK} opacity={0.22} />
          <path
            d={svg`M13 ${top + 6.6}C13 ${top - 5} 35 ${top - 5} 35 ${top + 6.6}Z`}
            fill={DEEP}
          />
          <circle cx={24} cy={top - 2.2} r={1.3} fill={INK} opacity={0.35} />
        </g>
      );
    case 'headphones':
      return (
        <g>
          <path
            d={svg`M6.2 22C6.2 ${top - 7} 41.8 ${top - 7} 41.8 22`}
            stroke={INK}
            strokeWidth={2.4}
            fill="none"
          />
          <rect x={2.6} y={17.5} width={7} height={12} rx={3} fill={DEEP} />
          <rect x={38.4} y={17.5} width={7} height={12} rx={3} fill={DEEP} />
        </g>
      );
    default:
      return null;
  }
}

/** Glasses and blush move with the face, so they are drawn inside it. */
export function BotFaceExtraArt({ face, eyes }: { face: BotFaceExtra | null; eyes: BotEyes }) {
  const [leftEye, rightEye] = eyeCentres(eyes);
  // Lenses never overlap, even over the closer-set eyes.
  const left = Math.min(leftEye, 18.8);
  const right = Math.max(rightEye, 29.2);
  switch (face) {
    case 'round-glasses':
      return (
        <g stroke={INK} strokeWidth={1.5} fill="var(--bot-shine)" fillOpacity={0.18}>
          <circle cx={left} cy={EYE_Y} r={4.5} />
          <circle cx={right} cy={EYE_Y} r={4.5} />
          <path
            d={svg`M${left + 4.5} ${EYE_Y - 0.6}Q24 ${EYE_Y - 2.2} ${right - 4.5} ${EYE_Y - 0.6}`}
            fill="none"
          />
        </g>
      );
    case 'square-glasses':
      return (
        <g stroke={INK} strokeWidth={1.5} fill="var(--bot-shine)" fillOpacity={0.18}>
          <rect x={left - 4.6} y={EYE_Y - 4} width={9.2} height={8} rx={2} />
          <rect x={right - 4.6} y={EYE_Y - 4} width={9.2} height={8} rx={2} />
          <path d={svg`M${left + 4.6} ${EYE_Y - 1}H${right - 4.6}`} fill="none" />
        </g>
      );
    case 'blush':
      return (
        <g fill="var(--bot-blush)" stroke="none">
          <ellipse cx={leftEye - 1.4} cy={EYE_Y + 6} rx={2.6} ry={1.5} />
          <ellipse cx={rightEye + 1.4} cy={EYE_Y + 6} rx={2.6} ry={1.5} />
        </g>
      );
    default:
      return null;
  }
}
