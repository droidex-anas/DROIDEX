import type { ProviderKind } from '@droidex/protocol';
import { MARK_PATHS } from '../../../components/ModelIcon';
import { PROVIDER_MARKS } from '../../providers/providerIdentity';

const CELLS = 21;

/** The harness mark as dots around its middle, each axis from -1 to 1. */
export function markPoints(provider: ProviderKind): [number, number][] {
  const mark = MARK_PATHS[PROVIDER_MARKS[provider]];
  const context = new OffscreenCanvas(CELLS, CELLS).getContext('2d');
  if (!context) return [];
  const scale = CELLS / Math.max(mark.width, mark.height);
  context.translate((CELLS - mark.width * scale) / 2, (CELLS - mark.height * scale) / 2);
  context.scale(scale, scale);
  context.fill(new Path2D(mark.d));
  const { data } = context.getImageData(0, 0, CELLS, CELLS);
  const points: [number, number][] = [];
  for (let index = 0; index < CELLS * CELLS; index++) {
    if (data[index * 4 + 3] < 120) continue;
    const col = index % CELLS;
    const row = Math.floor(index / CELLS);
    points.push([(col * 2) / (CELLS - 1) - 1, (row * 2) / (CELLS - 1) - 1]);
  }
  return points;
}
