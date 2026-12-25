import type { BotEyes, BotFaceExtra } from '@droidex/protocol';
import { EYE_Y, eyeCentres, svg } from './botGeometry';

/** Glasses and blush move with the face, so they are drawn inside it. */
export function BotFaceExtraArt({
  id,
  face,
  eyes,
}: {
  id: string;
  face: BotFaceExtra | null;
  eyes: BotEyes;
}) {
  const [leftEye, rightEye] = eyeCentres(eyes);
  switch (face) {
    case 'round-glasses':
    case 'square-glasses':
      return <Glasses id={id} square={face === 'square-glasses'} eyes={eyes} />;
    case 'blush':
      return (
        <g fill={`url(#${id}blush)`}>
          <ellipse cx={leftEye - 1.9} cy={EYE_Y + 6} rx={3.6} ry={2.5} />
          <ellipse cx={rightEye + 1.9} cy={EYE_Y + 6} rx={3.6} ry={2.5} />
        </g>
      );
    default:
      return null;
  }
}

const LENS = 4.6;

/** Wire frames that rest on the fur: their shadow, the lenses, then the wire. */
function Glasses({ id, square, eyes }: { id: string; square: boolean; eyes: BotEyes }) {
  const [leftEye, rightEye] = eyeCentres(eyes);
  // Lenses never overlap, even over the closer-set eyes.
  const left = Math.min(leftEye, 18.4);
  const right = Math.max(rightEye, 29.6);
  const inner = { left: left + LENS, right: right - LENS };
  const lenses = [left, right].map((cx) =>
    square ? roundedLens(cx) : svg`M${cx - LENS} ${EYE_Y}a${LENS} ${LENS} 0 1 1 0 .01Z`,
  );
  const bridge = svg`M${inner.left} ${EYE_Y - 0.8}Q24 ${EYE_Y - 2.4} ${inner.right} ${EYE_Y - 0.8}`;
  const arms = svg`M${left - LENS} ${EYE_Y - 1}h-1.1M${right + LENS} ${EYE_Y - 1}h1.1`;
  const wire = `${lenses.join('')}${bridge}${arms}`;
  const glints = [left, right].map((cx) => svg`M${cx - 2.9} ${EYE_Y - 0.4}l2.6 -2.6`).join('');
  return (
    <g fill="none" strokeLinecap="round">
      <path
        d={wire}
        stroke="var(--bot-hue-deep)"
        strokeOpacity={0.5}
        strokeWidth={2}
        transform="translate(0.2 0.9)"
      />
      <path d={lenses.join('')} fill="var(--bot-shine)" fillOpacity={0.05} />
      <path d={glints} stroke="var(--bot-shine)" strokeOpacity={0.22} strokeWidth={0.9} />
      <path d={wire} stroke={`url(#${id}wire)`} strokeWidth={1.5} />
    </g>
  );
}

function roundedLens(cx: number): string {
  return svg`M${cx - LENS + 2} ${EYE_Y - 4}h${LENS * 2 - 4}q2 0 2 2v4q0 2 -2 2h${4 - LENS * 2}q-2 0 -2 -2v-4q0 -2 2 -2Z`;
}
