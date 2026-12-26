import type { ReactNode } from 'react';
import { usePhoneNav } from './PhoneNavControls';

// Everything right of the sidebar, as one panel. Beside an open sidebar its
// facing corners are rounded and the sidebar's tone shows through them, so the
// panel floats on the sidebar instead of butting against it. With the sidebar
// folded the panel is the whole window and keeps the window's own corners.
export function MainPanel({
  besideSidebar,
  children,
}: {
  besideSidebar: boolean;
  children: ReactNode;
}) {
  // Inert while the phone's navigation drawer covers it.
  const covered = usePhoneNav().open;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 bg-sidebar">
      <main
        aria-hidden={covered || undefined}
        inert={covered}
        className={`relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-bg ${
          besideSidebar ? 'rounded-l-lg shadow-sm' : ''
        }`}
      >
        {children}
      </main>
    </div>
  );
}
