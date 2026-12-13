import type { ReactNode } from 'react';

// Everything right of the sidebar, as one panel. Beside an open sidebar its
// facing corners are rounded and the sidebar's tone shows through them, so the
// panel floats on the sidebar instead of butting against it. With the sidebar
// folded the panel is the whole window and keeps the window's own corners.
export function MainPanel({
  besideSidebar,
  inert = false,
  children,
}: {
  besideSidebar: boolean;
  /** True while the phone's navigation drawer covers it. */
  inert?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 bg-sidebar">
      <main
        aria-hidden={inert || undefined}
        inert={inert}
        className={`relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-bg ${
          besideSidebar ? 'rounded-l-lg shadow-sm' : ''
        }`}
      >
        {children}
      </main>
    </div>
  );
}
