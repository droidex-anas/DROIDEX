import { lazy, Suspense, useRef } from 'react';
import { SidebarAccount } from './SidebarAccount';
import { SidebarAppUpdateButton } from './SidebarAppUpdateButton';

const SidebarUsage = lazy(async () => {
  const module = await import('./bots/SidebarUsage');
  return { default: module.SidebarUsage };
});

export function SidebarFooter({ onNavigate }: { onNavigate?: () => void }) {
  const lineRef = useRef<HTMLDivElement>(null);

  return (
    <div className="shrink-0 px-2 pb-4 pt-4 short:pb-1.5 short:pt-1">
      <div ref={lineRef} className="flex items-center gap-1">
        <SidebarAccount onNavigate={onNavigate} />
        <SidebarAppUpdateButton />
        {/* Its place is kept, so the line stays put when it comes. */}
        <Suspense fallback={<span className="size-control-md shrink-0" />}>
          <SidebarUsage lineRef={lineRef} />
        </Suspense>
      </div>
    </div>
  );
}
