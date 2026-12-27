/** Designs of one canvas together, where its first one stood; anything else on its own. */
export function groupByCanvas<T>(
  items: readonly T[],
  canvasIdOf: (item: T) => string | undefined,
): T[][] {
  const groups: T[][] = [];
  const byCanvas = new Map<string, T[]>();
  for (const item of items) {
    const canvasId = canvasIdOf(item);
    const group = canvasId === undefined ? undefined : byCanvas.get(canvasId);
    if (group) {
      group.push(item);
      continue;
    }
    const started = [item];
    groups.push(started);
    if (canvasId !== undefined) byCanvas.set(canvasId, started);
  }
  return groups;
}
