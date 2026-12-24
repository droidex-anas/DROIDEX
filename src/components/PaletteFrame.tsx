import type { ReactNode, WheelEventHandler } from 'react';

// The box of a palette, shared by the palettes and what stands in while one
// loads, so nothing moves when the real one takes its place.
export function PaletteFrame({
  field,
  toolbar,
  footer,
  onWheel,
  children,
}: {
  field: ReactNode;
  toolbar?: ReactNode;
  footer: ReactNode;
  onWheel?: WheelEventHandler;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-0 w-full flex-col overflow-hidden rounded-lg bg-raised shadow-lg">
      <div className="px-4 pb-2.5 pt-3.5">
        <div className="flex min-h-control-sm items-center gap-3">{field}</div>
      </div>
      {toolbar && (
        <div className="px-4 pb-2">
          <div className="flex min-h-control-sm items-center">{toolbar}</div>
        </div>
      )}
      {/* A fixed result height keeps the centred dialog, and so the search
          field, from moving as filtering changes the number of results. */}
      <div className="h-96 min-h-0 overflow-y-auto px-1.5" onWheel={onWheel}>
        {children}
      </div>
      <div className="px-4 pb-3 pt-2.5">
        <div className="flex items-center justify-between gap-3">{footer}</div>
      </div>
    </div>
  );
}
