import { useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import {
  SIDEBAR_COLLAPSE_BELOW_PX,
  SIDEBAR_MAX_WIDTH_PX,
  SIDEBAR_MIN_WIDTH_PX,
} from '../lib/sidebarWidth';
import { PaneResizeHandle } from './utility/PaneResizeHandle';

const FOLD = { duration: 0.18, ease: [0.16, 1, 0.3, 1] } as const;
const FOLLOW_POINTER = { duration: 0 } as const;

export function ResizableSidebar({ children }: { children: ReactNode }) {
  const dispatch = useStoreDispatch();
  const collapsed = useStoreSelector((state) => state.sidebarCollapsed);
  const savedWidth = useStoreSelector((state) => state.sidebarWidth);
  // The width under the pointer. The store hears only the width a drag ends
  // on, so a drag that folds the sidebar reopens it at its last saved width.
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const width = dragWidth ?? savedWidth;

  return (
    // A fold mid-drag unmounts the handle before the pointer is released, so
    // the drag width is dropped once the fold ends rather than on release.
    <AnimatePresence
      initial={false}
      onExitComplete={() => {
        setDragWidth(null);
      }}
    >
      {!collapsed && (
        <motion.div
          key="sidebar"
          initial={{ width: 0, opacity: 0 }}
          animate={{
            width,
            opacity: 1,
            transition: dragWidth === null ? FOLD : FOLLOW_POINTER,
          }}
          exit={{ width: 0, opacity: 0, transition: FOLD }}
          className="relative h-full shrink-0 overflow-hidden"
        >
          {/* Holds its width while the wrapper folds, so nothing reflows. */}
          <div className="h-full" style={{ width }}>
            {children}
          </div>
          <PaneResizeHandle
            label="Resize sidebar"
            edge="right"
            quiet
            width={width}
            min={SIDEBAR_MIN_WIDTH_PX}
            max={SIDEBAR_MAX_WIDTH_PX}
            onResize={setDragWidth}
            onResizeEnd={(widthPx) => {
              dispatch({ type: 'SET_SIDEBAR_WIDTH', widthPx });
              setDragWidth(null);
            }}
            collapse={{
              belowPx: SIDEBAR_COLLAPSE_BELOW_PX,
              onCollapse: () => {
                setDragWidth(null);
                // The handle stays live while a shortcut fold plays out, so
                // crossing the fold point then must not reopen the sidebar.
                dispatch({ type: 'COLLAPSE_SIDEBAR' });
              },
            }}
          />
        </motion.div>
      )}
    </AnimatePresence>
  );
}
