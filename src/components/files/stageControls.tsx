import { ChevronLeft, ChevronRight, Minus, Plus, type IconComponent } from '@droidex/icons';
import { ZOOM_STEP } from '../media/useZoomPan';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';

export function StageAction({
  label,
  icon,
  disabled,
  onClick,
}: {
  label: string;
  icon: IconComponent;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip label={label} placement="top">
      <Button
        variant="ghost"
        size="sm"
        icon={icon}
        aria-label={label}
        // Not `disabled`: that would drop the focus, and with it the keys, on the last step.
        aria-disabled={disabled}
        className={disabled ? 'cursor-default opacity-40' : undefined}
        onClick={disabled ? undefined : onClick}
      />
    </Tooltip>
  );
}

/** Steps through pages or pictures: ‹ 2 of 6 ›. */
export function StagePager({
  noun,
  index,
  count,
  onShow,
}: {
  noun: string;
  index: number;
  count: number;
  onShow: (index: number) => void;
}) {
  return (
    <>
      <StageAction
        label={`Previous ${noun}`}
        icon={ChevronLeft}
        disabled={index === 0}
        onClick={() => {
          onShow(index - 1);
        }}
      />
      <span aria-live="polite" className="px-1 text-label tabular-nums text-secondary">
        {index + 1} of {count}
      </span>
      <StageAction
        label={`Next ${noun}`}
        icon={ChevronRight}
        disabled={index === count - 1}
        onClick={() => {
          onShow(index + 1);
        }}
      />
    </>
  );
}

export function StageZoom({
  percent,
  canZoomIn,
  canZoomOut,
  zoomBy,
  reset,
}: {
  percent: number;
  canZoomIn: boolean;
  canZoomOut: boolean;
  zoomBy: (factor: number) => void;
  reset: () => void;
}) {
  return (
    <>
      <StageAction
        label="Zoom out"
        icon={Minus}
        disabled={!canZoomOut}
        onClick={() => {
          zoomBy(1 / ZOOM_STEP);
        }}
      />
      <Tooltip label="Fit" placement="top">
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Zoom ${String(percent)}%, fit`}
          onClick={reset}
        >
          <span className="tabular-nums">{percent}%</span>
        </Button>
      </Tooltip>
      <StageAction
        label="Zoom in"
        icon={Plus}
        disabled={!canZoomIn}
        onClick={() => {
          zoomBy(ZOOM_STEP);
        }}
      />
    </>
  );
}
