import { clamp } from './effortSliderSpring';

/**
 * The persistent field: a violet night sky that the thumb pulls across the rail
 * as it runs to the end. A soft glow wanders through it and stars drift past,
 * nearer ones faster, with a rush when it turns on.
 */
export interface PersistentFieldFrame {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  /** How far the field reaches from the left edge: under the thumb, and the whole rail at the end. */
  reach: number;
  time: number;
  opacity: number;
  startedAt: number;
  reducedMotion: boolean;
}

interface Star {
  x: number;
  y: number;
  /** 0 is far away, 1 is near: nearer stars are larger, brighter and faster. */
  depth: number;
  phase: number;
}

const fraction = (n: number) => n - Math.floor(n);
const seeded = (n: number) => fraction(Math.sin(n * 127.1) * 43758.5453);

const STARS: readonly Star[] = Array.from({ length: 40 }, (_, i) => ({
  x: seeded(i + 1),
  y: 0.08 + 0.84 * seeded(i + 101),
  depth: seeded(i + 201) ** 2,
  phase: seeded(i + 301) * Math.PI * 2,
}));

export function paintPersistentField(frame: PersistentFieldFrame): void {
  const { ctx, width, height, reach, time, opacity, startedAt, reducedMotion } = frame;
  if (opacity < 0.002) return;
  const t = reducedMotion ? 0 : time / 1000;
  const age = reducedMotion ? 0 : Math.max(0, time - startedAt) / 1000;
  const rush = 0.5 * (1 - Math.exp(-age / 0.7));

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, reach, height);
  ctx.clip();
  ctx.globalAlpha = opacity;

  const sky = ctx.createLinearGradient(0, 0, width, 0);
  sky.addColorStop(0, '#2a1352');
  sky.addColorStop(0.5, '#55338f');
  sky.addColorStop(1, '#46296f');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);

  const glowX = width * (0.48 + 0.24 * Math.sin(t * 0.45));
  const glow = ctx.createRadialGradient(glowX, height / 2, 0, glowX, height / 2, width * 0.3);
  glow.addColorStop(0, 'rgba(139, 92, 214, 0.55)');
  glow.addColorStop(1, 'rgba(139, 92, 214, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = '#e9dcff';
  for (const { x, y, depth, phase } of STARS) {
    const drift = (0.25 + 0.75 * depth) * (t * 0.03 + rush);
    const twinkle = 0.78 + 0.22 * Math.sin(t * 1.7 + phase);
    ctx.globalAlpha = clamp(opacity * twinkle * (0.4 + 0.6 * depth));
    ctx.beginPath();
    ctx.arc(
      fraction(x - drift) * width,
      y * height,
      height * (0.022 + 0.035 * depth),
      0,
      Math.PI * 2,
    );
    ctx.fill();
  }
  ctx.restore();
}
