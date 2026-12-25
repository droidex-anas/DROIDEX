import type { BotEyes } from '@droidex/protocol';
import { EYE_Y, eyeCentres, svg } from './botGeometry';
import type { Picture } from './plush/plushArt';

/**
 * `open` is the eye style itself. The other poses are shared by every style:
 * smile arcs when it is happy, closed arcs asleep, squeezed shut on a wince.
 */
export type EyePose = 'open' | 'happy' | 'closed' | 'squeeze';

/** Glass beads, sewn into the fur: half-width, half-height, and how far off the eye line. */
const BEAD: Record<BotEyes, { rx: number; ry: number; dy: number }> = {
  bean: { rx: 2.2, ry: 3.8, dy: 0 },
  dot: { rx: 2.25, ry: 2.25, dy: 0.5 },
  round: { rx: 3.4, ry: 3.45, dy: 0 },
  sleepy: { rx: 2.9, ry: 3.1, dy: 0.4 },
  wide: { rx: 2.4, ry: 3.5, dy: 0 },
};

/** The paints a face shares; `id` keeps them this avatar's own. */
export function FacePaints({ id, scale }: { id: string; scale: number }) {
  // A blush's soft edge is all there is of it when small, so it fills in.
  const small = scale - 1;
  return (
    <>
      <radialGradient id={`${id}socket`}>
        <stop offset="0.55" stopColor="var(--bot-hue-deep)" stopOpacity="0.75" />
        <stop offset="1" stopColor="var(--bot-hue-deep)" stopOpacity="0" />
      </radialGradient>
      <linearGradient id={`${id}bead`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="var(--bot-ink)" />
        <stop offset="0.5" stopColor="var(--bot-bead)" />
        <stop offset="1" stopColor="var(--bot-bead-glow)" />
      </linearGradient>
      <radialGradient id={`${id}shine`}>
        <stop offset="0.72" stopColor="var(--bot-shine)" stopOpacity="0.96" />
        <stop offset="1" stopColor="var(--bot-shine)" stopOpacity="0" />
      </radialGradient>
      <linearGradient id={`${id}lid`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="var(--bot-shine)" stopOpacity="0.16" />
        <stop offset="0.45" stopColor="var(--bot-hue-deep)" stopOpacity="0" />
        <stop offset="1" stopColor="var(--bot-hue-deep)" stopOpacity="0.9" />
      </linearGradient>
      <linearGradient id={`${id}wire`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="var(--bot-wire)" />
        <stop offset="0.6" stopColor="var(--bot-bead)" />
      </linearGradient>
      <radialGradient id={`${id}blush`}>
        <stop offset={0.25 + small * 1.75} stopColor="var(--bot-blush)" stopOpacity={0.8 + small} />
        <stop offset="1" stopColor="var(--bot-blush)" stopOpacity="0" />
      </radialGradient>
    </>
  );
}

/** Where the fur gives way round each eye. It stays put while the eyes blink. */
export function BotSockets({ id, eyes, scale }: { id: string; eyes: BotEyes; scale: number }) {
  const { rx, ry, dy } = BEAD[eyes];
  return eyeCentres(eyes).map((cx) => (
    <ellipse
      key={cx}
      cx={cx}
      cy={EYE_Y + dy + 0.3}
      rx={rx * scale + 2}
      ry={ry * scale + 2}
      fill={svgPaint(id, 'socket')}
    />
  ));
}

function svgPaint(id: string, paint: string): string {
  return `url(#${id}${paint})`;
}

function OpenEye({
  id,
  eyes,
  cx,
  scale,
}: {
  id: string;
  eyes: BotEyes;
  cx: number;
  scale: number;
}) {
  const { rx, ry, dy } = BEAD[eyes];
  const cy = EYE_Y + dy;
  return (
    <>
      <ellipse cx={cx} cy={cy} rx={rx * scale} ry={ry * scale} fill={svgPaint(id, 'bead')} />
      {eyes !== 'sleepy' && (
        <circle
          cx={cx - rx * scale * 0.32}
          cy={cy - ry * scale * 0.42}
          r={Math.min(rx, ry) * scale * 0.36}
          fill={svgPaint(id, 'shine')}
        />
      )}
    </>
  );
}

/** Sleepy eyes' lids: a fold of the bot's own fur, drawn down over half of each bead. */
function Lids({ id, fur, scale }: { id: string; fur: Picture; scale: number }) {
  const rx = BEAD.sleepy.rx * scale + 0.7;
  const ry = BEAD.sleepy.ry * scale + 0.9;
  const hem = EYE_Y + BEAD.sleepy.dy + 0.1;
  const folds = eyeCentres('sleepy')
    .map(
      (cx) =>
        svg`M${cx - rx} ${hem}A${rx} ${ry} 0 0 1 ${cx + rx} ${hem}Q${cx} ${hem + 0.9} ${cx - rx} ${hem}Z`,
    )
    .join('');
  const { src, ...box } = fur;
  return (
    <>
      <clipPath id={`${id}lids`}>
        <path d={folds} />
      </clipPath>
      <image href={src} {...box} clipPath={svgPaint(id, 'lids')} />
      <path d={folds} fill={svgPaint(id, 'lid')} />
    </>
  );
}

function posedEye(pose: Exclude<EyePose, 'open'>, cx: number, side: -1 | 1): string {
  switch (pose) {
    case 'happy':
      return svg`M${cx - 3} ${EYE_Y + 1.6}q3-4.6 6 0`;
    case 'closed':
      return svg`M${cx - 3} ${EYE_Y + 0.5}q3 2.8 6 0`;
    case 'squeeze':
      // Chevrons pointing in: > on the left eye, < on the right.
      return svg`M${cx + side * 2.4} ${EYE_Y - 2.4}l${-side * 4} 2.4l${side * 4} 2.4`;
  }
}

export function BotEyesArt({
  id,
  eyes,
  pose,
  fur,
  scale,
}: {
  id: string;
  eyes: BotEyes;
  pose: EyePose;
  /** The bot's body, for lids to be made of. */
  fur: Picture;
  scale: number;
}) {
  const [left, right] = eyeCentres(eyes);
  if (pose === 'open') {
    return (
      <>
        <OpenEye id={id} eyes={eyes} cx={left} scale={scale} />
        <OpenEye id={id} eyes={eyes} cx={right} scale={scale} />
        {eyes === 'sleepy' && <Lids id={id} fur={fur} scale={scale} />}
      </>
    );
  }
  return <Stitch d={posedEye(pose, left, -1) + posedEye(pose, right, 1)} width={1.6 * scale} />;
}

/** Thread pulled into the fur, in the groove it makes. */
function Stitch({ d, width }: { d: string; width: number }) {
  return (
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} stroke="var(--bot-hue-deep)" strokeOpacity={0.22} strokeWidth={width + 2.6} />
      <path d={d} stroke="var(--bot-hue-deep)" strokeOpacity={0.3} strokeWidth={width + 1.3} />
      <path d={d} stroke="var(--bot-bead)" strokeWidth={width} />
    </g>
  );
}

/** Worried felt brows, raised in the middle, while the bot is stuck. */
export function BotBrows({ eyes, scale }: { eyes: BotEyes; scale: number }) {
  const [left, right] = eyeCentres(eyes);
  const y = EYE_Y + BEAD[eyes].dy - BEAD[eyes].ry * scale - 2.6;
  const brows = svg`M${left - 2.4} ${y + 0.8}l4.6 -1.8M${right + 2.4} ${y + 0.8}l-4.6 -1.8`;
  return (
    <g fill="none" strokeLinecap="round">
      <path
        d={brows}
        stroke="var(--bot-hue-deep)"
        strokeOpacity={0.45}
        strokeWidth={3 * scale}
        transform="translate(0 0.6)"
      />
      <path d={brows} stroke="var(--bot-felt)" strokeWidth={2 * scale} />
      <path
        d={brows}
        stroke="var(--bot-hue-deep)"
        strokeWidth={0.7 * scale}
        transform="translate(0 -0.4)"
      />
    </g>
  );
}

/** Shown only while the bot talks; its openness follows --bot-talk. */
export function BotMouth() {
  return (
    <ellipse
      className="bot-mouth"
      cx={24}
      cy={EYE_Y + 7.5}
      rx={2.4}
      ry={2.1}
      fill="var(--bot-mouth)"
      stroke="var(--bot-hue-deep)"
      strokeWidth={0.7}
    />
  );
}
