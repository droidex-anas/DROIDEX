// The parts of the board's floating bars: a tool, an icon button whose
// accessible name is the plain label and whose tooltip adds its key, and the
// separator between a bar's groups.

import type { ReactNode } from 'react';
import type { Side } from '@floating-ui/react';
import { Tooltip } from '../../components/ui/Tooltip';

export function Tool({
  label,
  tip,
  tipSide = 'top',
  pressed,
  expanded,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  tip: string;
  /** The side away from the board edge the bar sits on. */
  tipSide?: Side;
  pressed?: boolean;
  /** For a tool that shows or hides a panel, in place of `pressed`. */
  expanded?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip label={tip} placement={tipSide}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        aria-expanded={expanded}
        disabled={disabled}
        onClick={onClick}
        className="canvas-tool"
      >
        {children}
      </button>
    </Tooltip>
  );
}

export function ToolDivider() {
  return <span aria-hidden className="canvas-tool-divider" />;
}
