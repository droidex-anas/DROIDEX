import { Suspense, type ComponentProps } from 'react';
import { useStoreSelector } from '../hooks/useStore';
import { LazyTeammatesList } from '../lib/lazySurfaces';
import { useBotChatOpen } from './bots/botChatOpen';
import Sidebar from './Sidebar';
import { cn } from './ui/cn';

/**
 * The sidebar, and in its place the team while Teammates is open. The chats stay
 * mounted under it, so they come back as they were left. Both can be seen through,
 * so one goes at once and only the other fades in.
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
          'h-full',
          // Until the team stands beside them, the chats stay.
          showsTeam ? '[&:has(+*)]:opacity-0' : 'transition-opacity duration-quick ease-out',
        )}
      >
        <Sidebar {...props} />
      </div>
      <Suspense fallback={null}>
        {showsTeam && (
          <div className="cue-enter absolute inset-0">
            <LazyTeammatesList onNavigate={props.onNavigate} />
          </div>
        )}
      </Suspense>
    </div>
  );
}
