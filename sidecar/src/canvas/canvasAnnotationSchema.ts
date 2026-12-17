// Board annotations: the sketches, shapes, labels and notes drawn over a canvas
// by the user or an agent. Shared limits and wire schemas live in @droidex/protocol.

import {
  ANNOTATION_LIMITS,
  type Annotation,
  type AnnotationAuthor,
  type AnnotationDraft,
  type AnnotationPoint,
} from '@droidex/protocol';

export { ANNOTATION_LIMITS };
export { annotateCanvasInputSchema, annotationSchema } from '@droidex/protocol/wire';
export type {
  Annotation,
  AnnotationAuthor,
  AnnotationDraft,
  AnnotationPoint,
} from '@droidex/protocol';

/** The annotation a draft saves as, keeping its first author and creation time. */
export function savedAnnotation(
  draft: AnnotationDraft,
  author: AnnotationAuthor,
  now: number,
  previous: Annotation | undefined,
): Annotation {
  const stamp = {
    author: previous?.author ?? author,
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  };
  if (draft.kind !== 'path') return { ...draft, ...stamp };
  const points = simplifiedStroke(draft.points, ANNOTATION_LIMITS.maxSavedPathPoints).map(
    ({ x, y }) => ({ x: tenth(x), y: tenth(y) }),
  );
  return { ...draft, points, ...stamp };
}

/** A kept point this close to the line its neighbours draw carries no shape. */
const STRAIGHT_STROKE_PX = 0.5;

/**
 * Thins a stroke to `maxPoints` without letting one end of it dominate the
 * sample: the drawn path is cut into as many equal parts as there are points to
 * keep, and each part gives up the one point it cannot lose, the point farthest
 * from the chord across that part. A corner survives wherever it is drawn, while
 * a straight run costs nothing, and ranking every point of the whole stroke
 * instead would keep a uniform zigzag only where it happens to deviate most.
 */
export function simplifiedStroke(
  points: readonly AnnotationPoint[],
  maxPoints: number,
): AnnotationPoint[] {
  if (points.length <= maxPoints) return [...points];
  const interiorPoints = points.length - 2;
  const parts = maxPoints - 2;
  const sampled: number[] = [0];
  for (let part = 0; part < parts; part += 1) {
    const first = 1 + Math.floor((part * interiorPoints) / parts);
    const last = 1 + Math.floor(((part + 1) * interiorPoints) / parts);
    sampled.push(mostSignificantPoint(points, first, last));
  }
  sampled.push(points.length - 1);
  return keepBends(points, sampled);
}

/** The point of `first` .. `last - 1` farthest from the chord before it to `last`. */
function mostSignificantPoint(
  points: readonly AnnotationPoint[],
  first: number,
  last: number,
): number {
  const start = points[first - 1];
  const end = points[last];
  let significant = first;
  let farthest = -1;
  for (let index = first; index < last; index += 1) {
    const distance = segmentDistance(points[index], start, end);
    if (distance <= farthest) continue;
    significant = index;
    farthest = distance;
  }
  return significant;
}

/** Drops the sampled points that only repeat the line between their neighbours. */
function keepBends(
  points: readonly AnnotationPoint[],
  sampled: readonly number[],
): AnnotationPoint[] {
  const kept = [sampled[0]];
  for (let position = 1; position < sampled.length - 1; position += 1) {
    const previous = points[kept[kept.length - 1]];
    const next = points[sampled[position + 1]];
    const distance = segmentDistance(points[sampled[position]], previous, next);
    if (distance <= STRAIGHT_STROKE_PX) continue;
    kept.push(sampled[position]);
  }
  kept.push(sampled[sampled.length - 1]);
  return kept.map((index) => points[index]);
}

/** How far `point` lies from the segment between `start` and `end`. */
function segmentDistance(
  point: AnnotationPoint,
  start: AnnotationPoint,
  end: AnnotationPoint,
): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const along =
    lengthSquared === 0
      ? 0
      : Math.max(
          0,
          Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared),
        );
  return Math.hypot(point.x - (start.x + along * dx), point.y - (start.y + along * dy));
}

function tenth(value: number): number {
  return Math.round(value * 10) / 10;
}
