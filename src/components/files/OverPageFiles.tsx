import { lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { showOverPage, useOverPageFiles } from '../../lib/openedFiles';

// The viewer and its renderers (pdf.js, the document view) load on first open.
const FileViewer = lazy(() => import('./FileViewer').then((m) => ({ default: m.FileViewer })));

/** Shows what was opened where there is no side panel. Mounted once, at the app's root. */
export function OverPageFiles() {
  const opened = useOverPageFiles();
  return (
    opened &&
    // Portalled: it can be opened from inside another dialog, and goes over it.
    createPortal(
      <Suspense fallback={null}>
        <FileViewer
          key={opened.opening}
          opened={opened}
          onClose={() => {
            showOverPage(null);
          }}
        />
      </Suspense>,
      document.body,
    )
  );
}
