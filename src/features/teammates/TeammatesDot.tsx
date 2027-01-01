import { useEffect, useState } from 'react';
import { StateDot } from '../../components/ActivityStatusGlyph';
import { useStoreSelector } from '../../hooks/useStore';
import { useTeammates } from './client';
import { hasMet, newsOf, rememberMet } from './teammateNews';

/** Whether the user has yet to open the page for the first time. */
function useIsNew(): boolean {
  const open = useStoreSelector(({ mainView }) => mainView === 'teammates');
  const [met, setMet] = useState(hasMet);
  useEffect(() => {
    if (open) setMet(true);
  }, [open]);
  return !met;
}

/** What a teammate's row says, on the way to the list. Tells the sidebar once there is a teammate. */
export function TeammatesDot({ onTeam }: { onTeam: () => void }) {
  const teammates = useTeammates((all) => all.teammates);
  const loaded = useTeammates((all) => all.loaded);
  const isTeam = teammates.length > 0;
  const isNew = useIsNew();
  useEffect(() => {
    if (!isTeam) return;
    rememberMet();
    onTeam();
  }, [isTeam, onTeam]);
  const says = useStoreSelector((state) => {
    const news = teammates.map(({ id }) => newsOf(state, id));
    if (news.some(({ asking }) => asking)) return 'Waits for you';
    return news.some(({ unread }) => unread) ? 'Unread' : undefined;
  });
  // Not before it is known that there is nobody, or it would show for a moment.
  if (isNew && loaded && !isTeam) return <span className="text-caption text-link">New</span>;
  return says && <StateDot asking={says !== 'Unread'} label={says} />;
}
