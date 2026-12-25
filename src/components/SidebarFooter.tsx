import { useEffect, useRef } from 'react';
import { Settings } from '@droidex/icons';
import { useStoreDispatch } from '../hooks/useStore';
import { bindLazySurfaceIntent } from '../lib/chunkPreloader';
import { Row } from './ui/Row';
import { SidebarAppUpdateButton } from './SidebarAppUpdateButton';

export function SidebarFooter() {
  const dispatch = useStoreDispatch();
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => bindLazySurfaceIntent('settings', settingsButtonRef.current), []);

  return (
    <div className="shrink-0 px-2 pb-4 pt-4 short:pb-1.5 short:pt-1">
      <div className="flex items-center gap-1">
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
      </div>
    </div>
  );
}
