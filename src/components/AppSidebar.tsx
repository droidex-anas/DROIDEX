import { Suspense, type ComponentProps } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useStoreSelector } from '../hooks/useStore';
import { LazyTeammatesList } from '../lib/lazySurfaces';
import { TRANSITION } from '../lib/motion';
import { useBotChatOpen } from './bots/botChatOpen';
import Sidebar from './Sidebar';
import { cn } from './ui/cn';

/**
 * The sidebar, and over it the team while Teammates is open. The chats stay
 * mounted under it, so they come back as they were left.
 */
export function AppSidebar(props: ComponentProps<typeof Sidebar>) {
  const inTeammates = useStoreSelector((state) => state.mainView === 'teammates');
  const botOpen = useBotChatOpen();
  const showsTeam = inTeammates && !botOpen;
  return (
    <div className="relative h-full">
      <div
        inert={showsTeam}
        data-pause-animations={showsTeam || undefined}
        className={cn(
          'h-full transition-opacity duration-quick ease-out',
          showsTeam && 'opacity-0',
        )}
      >
        <Sidebar {...props} />
      </div>
      <AnimatePresence initial={false}>
        {showsTeam && (
          <motion.div
            key="team"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={TRANSITION.quick}
            className="absolute inset-0"
          >
            <Suspense fallback={null}>
              <LazyTeammatesList onNavigate={props.onNavigate} />
            </Suspense>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
