import { lazy, Suspense, useEffect, useRef } from 'react';
import { Settings } from '@droidex/icons';
import { useStoreDispatch } from '../hooks/useStore';
import { bindLazySurfaceIntent } from '../lib/chunkPreloader';
import { Row } from './ui/Row';
import { BOT_PREVIEW_ENABLED } from './bots/botPreview';
import { SidebarAppUpdateButton } from './SidebarAppUpdateButton';

// Bot reads what is used of your plans, so the rings show once it has.
const SidebarUsage = lazy(async () => {
  const module = await import('./bots/SidebarUsage');
  return { default: module.SidebarUsage };
});

export function SidebarFooter() {
  const dispatch = useStoreDispatch();
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  useEffect(() => bindLazySurfaceIntent('settings', settingsButtonRef.current), []);

  return (
    <div className="shrink-0 px-2 pb-4 pt-4 short:pb-1.5 short:pt-1">
      <div ref={lineRef} className="flex items-center gap-1">
        <Row
          ref={settingsButtonRef}
          icon={<Settings className="size-icon-md" />}
          label="Settings"
          onClick={() => {
            dispatch({ type: 'TOGGLE_SETTINGS' });
          }}
          className="min-w-0 flex-1"
        />
        <SidebarAppUpdateButton />
        {BOT_PREVIEW_ENABLED && (
          <Suspense fallback={null}>
            <SidebarUsage lineRef={lineRef} />
          </Suspense>
        )}
      </div>
    </div>
  );
}
