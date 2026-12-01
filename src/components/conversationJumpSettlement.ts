// Settlement ownership for piano-rail jump navigation. scrollToIndex positions
// unmounted rows by their estimated height, so the first landing drifts as real
// row heights measure. While a jump owns the target, every virtualizer change
// re-aligns the row to the scroller's top; ownership yields to genuine user
// input, a conversation switch (the target key disappears), or a jump to the
// latest output (the scroller rests at the end with the target unmounted).

export type JumpSettlementAction =
  | { type: 'correct'; deltaPx: number }
  | { type: 'rescroll' }
  | { type: 'settle' }
  | { type: 'yield' };

export function jumpSettlementAction({
  targetIndex,
  targetMounted,
  rowViewportDeltaPx,
  distanceFromEndPx,
  pinThresholdPx,
}: {
  targetIndex: number | null;
  targetMounted: boolean;
  rowViewportDeltaPx: number | null;
  distanceFromEndPx: number;
  pinThresholdPx: number;
}): JumpSettlementAction {
  if (targetIndex === null) return { type: 'yield' };
  const atEnd = distanceFromEndPx <= pinThresholdPx;
  if (!targetMounted) return atEnd ? { type: 'yield' } : { type: 'rescroll' };
  const delta = rowViewportDeltaPx ?? 0;
  if (Math.abs(delta) <= 1) return { type: 'settle' };
  // Correcting at the end clamp writes nothing, but a growing transcript can
  // open room below the target, so ownership rides out the clamp.
  return { type: 'correct', deltaPx: delta };
}
