import { VisualizeIcon } from './icons/VisualizeIcon';

// What a visualization is doing before it can be used. It stands where the
// finished one keeps its full screen button, so one takes the other's place.
export function AppLoadingSurface({ title }: { title: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={title}
      className="mt-1 flex h-control-sm items-center gap-2 text-secondary"
    >
      <VisualizeIcon className="size-icon-md shrink-0" />
      <span className="shimmer-text text-body">{title}</span>
    </div>
  );
}
