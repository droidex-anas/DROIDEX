// The expanded board's own top row (spec §4), in place of the utility pane's
// tab strip. It exists only while the board is expanded, so `Canvas` is the
// segment it is on and `Chat` is the way back to the docked width — which
// leaves the composer exactly where it is.

import { BrandMark } from '../../components/BrandMark';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { CanvasMenu } from './CanvasMenu';

// Canvas is the only width this header shows, so picking Chat docks the board.
const WIDTHS = [
  { value: 'chat', label: 'Chat' },
  { value: 'canvas', label: 'Canvas' },
] as const;

export function CanvasHeader({
  appSessionId,
  canvasId,
  onDock,
}: {
  appSessionId: string;
  canvasId: string | null;
  onDock: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <BrandMark size={13} className="shrink-0 text-primary" />
      <CanvasMenu appSessionId={appSessionId} canvasId={canvasId} />
      <div className="flex min-w-0 flex-1 items-center justify-end">
        <SegmentedControl label="Board width" options={WIDTHS} value="canvas" onChange={onDock} />
      </div>
    </div>
  );
}
