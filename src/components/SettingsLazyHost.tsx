import { Suspense } from 'react';
import { motion } from 'framer-motion';
import { SettingsPanelSkeleton } from './skeletons/WorkspaceSkeletons';
import { useStoreSelector } from '../hooks/useStore';
import { LazySettingsPanel } from '../lib/lazySurfaces';

// Sync motion shell so App's AnimatePresence can run enter/exit while the
// settings chunk loads behind an in-layout skeleton. On a phone it covers the
// navigation drawer it is opened from; the sheets it opens portal after it.
export function SettingsLazyHost() {
  const sidebarWidth = useStoreSelector((state) => state.sidebarWidth);
  return (
    <motion.div
      className="fixed inset-0 z-50 flex bg-bg phone:z-dialog"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16 }}
    >
      <Suspense fallback={<SettingsPanelSkeleton navWidth={sidebarWidth} />}>
        <LazySettingsPanel />
      </Suspense>
    </motion.div>
  );
}
