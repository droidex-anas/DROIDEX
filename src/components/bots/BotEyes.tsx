import type { BotEyes } from '@droidex/protocol';
import { EYE_Y, eyeCentres, svg } from './botGeometry';

/**
 * `open` is the eye style itself. The other poses are shared by every style:
 * smile arcs when it is happy, closed arcs asleep, squeezed shut on a wince.
 */
export type EyePose = 'open' | 'happy' | 'closed' | 'squeeze';

function OpenEye({ eyes, cx }: { eyes: BotEyes; cx: number }) {
  switch (eyes) {
    case 'bean':
      return <ellipse cx={cx} cy={EYE_Y} rx={2.3} ry={4.1} />;
    case 'dot':
      return <circle cx={cx} cy={EYE_Y + 0.5} r={2.3} />;
    case 'round':
      return (
        <>
          <circle cx={cx} cy={EYE_Y} r={3.5} />
          <circle cx={cx - 1.1} cy={EYE_Y - 1.2} r={1.15} fill="var(--bot-shine)" stroke="none" />
        </>
      );
    case 'sleepy':
      return <path d={svg`M${cx - 2.7} ${EYE_Y - 0.4}h5.4a2.7 3 0 0 1-5.4 0z`} />;
    case 'wide':
      return <ellipse cx={cx} cy={EYE_Y} rx={2.5} ry={3.7} />;
  }
}

function posedEye(pose: Exclude<EyePose, 'open'>, cx: number, side: -1 | 1): string {
  switch (pose) {
    case 'happy':
      return svg`M${cx - 3} ${EYE_Y + 2}q3-5 6 0`;
    case 'closed':
      return svg`M${cx - 3} ${EYE_Y + 0.5}q3 3 6 0`;
    case 'squeeze':
      // Chevrons pointing in: > on the left eye, < on the right.
      return svg`M${cx + side * 2.4} ${EYE_Y - 2.6}l${-side * 4} 2.6l${side * 4} 2.6`;
  }
}

export function BotEyesArt({ eyes, pose }: { eyes: BotEyes; pose: EyePose }) {
  const [left, right] = eyeCentres(eyes);
  if (pose === 'open') {
    return (
      <g stroke="none">
        <OpenEye eyes={eyes} cx={left} />
        <OpenEye eyes={eyes} cx={right} />
      </g>
    );
  }
  return (
    <g fill="none" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round">
      <path d={posedEye(pose, left, -1)} />
      <path d={posedEye(pose, right, 1)} />
    </g>
  );
}

/** Worried brows, raised in the middle, while the bot is stuck. */
export function BotBrows({ eyes }: { eyes: BotEyes }) {
  const [left, right] = eyeCentres(eyes);
  const y = EYE_Y - 7;
  return (
    <path
      d={svg`M${left - 2.6} ${y + 1.6}l5 -2.2M${right + 2.6} ${y + 1.6}l-5 -2.2`}
      fill="none"
      strokeWidth={1.9}
      strokeLinecap="round"
    />
  );
}

/** Shown only while the bot talks; its openness follows --bot-talk. */
export function BotMouth() {
  return <ellipse className="bot-mouth" cx={24} cy={EYE_Y + 7.5} rx={2.4} ry={2.1} stroke="none" />;
}
