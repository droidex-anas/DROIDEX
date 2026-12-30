import { lazy, Suspense, useRef } from 'react';
import { useHasUnreadReleaseNotes } from '../features/release-notes/readVersion';
import { useAppUpdate } from '../lib/appUpdate';
import { SidebarAccount } from './SidebarAccount';
import { LazyBoundary } from './ui/LazyBoundary';

const SidebarAppUpdate = lazy(() => import('./SidebarAppUpdate'));

const SidebarUsage = lazy(async () => {
  const module = await import('./bots/SidebarUsage');
  return { default: module.SidebarUsage };
});

export function SidebarFooter({ onNavigate }: { onNavigate?: () => void }) {
  const lineRef = useRef<HTMLDivElement>(null);
  const update = useAppUpdate();
  const hasUnreadNotes = useHasUnreadReleaseNotes(update?.current);

  return (
    <div className="shrink-0 px-2 pb-4 pt-4 short:pb-1.5 short:pt-1">
      {update && (update.status !== 'idle' || hasUnreadNotes) && (
        <LazyBoundary>
          <SidebarAppUpdate update={update} onNavigate={onNavigate} />
        </LazyBoundary>
      )}
      <div ref={lineRef} className="flex items-center gap-1">
        <SidebarAccount onNavigate={onNavigate} />
        {/* Its place is kept, so the line stays put when it comes. */}
        <Suspense fallback={<span className="size-control-md shrink-0" />}>
          <SidebarUsage lineRef={lineRef} />
        </Suspense>
      </div>
    </div>
  );
}
