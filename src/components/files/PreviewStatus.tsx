import type { ReactNode } from 'react';
import { AlertTriangle } from '@droidex/icons';
import { Spinner } from '../ui/Spinner';

// Most previews arrive within a frame or two; a loading indicator waits 300ms
// before it fades in (feel.md), so quick opens go straight to the real file.
const LOADING_REVEAL_DELAY = { animationDelay: '300ms', animationFillMode: 'both' } as const;

const PREVIEW_SKELETON_LINES = ['44%', '82%', '76%', '64%', '88%', '52%', '70%'] as const;

export function PreviewLoading({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-label={label}
      className="skeleton-delayed flex h-full flex-col gap-3 p-6"
    >
      <div className="skeleton-block h-4 w-40" aria-hidden="true" />
      <div className="mt-2 space-y-2">
        {PREVIEW_SKELETON_LINES.map((width, index) => (
          <div key={index} className="skeleton-block h-3" style={{ width }} aria-hidden="true" />
        ))}
      </div>
      <p className="skeleton-slow-note pt-2 text-caption text-muted">{label}</p>
    </div>
  );
}

export function PreviewBusyChip({ label }: { label: string }) {
  return (
    <div
      className="absolute right-3 top-3 flex items-center gap-2 rounded-md bg-raised px-2 py-1 text-caption text-muted shadow-sm animate-fade-in motion-reduce:animate-none"
      style={LOADING_REVEAL_DELAY}
    >
      <Spinner className="size-icon-sm motion-safe:animate-spin-slow" />
      {label}
    </div>
  );
}

export function PreviewProblem({
  title,
  detail,
  children,
}: {
  title: string;
  detail?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
      <AlertTriangle className="size-icon-md text-warning" />
      <p className="max-w-sm text-prose font-semibold text-balance text-primary">{title}</p>
      {detail && <p className="max-w-sm break-words text-body text-muted">{detail}</p>}
      {children}
    </div>
  );
}
