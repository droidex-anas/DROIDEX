import { useEffect } from 'react';
import { StateDot } from '../../components/ActivityStatusGlyph';
import { useStoreSelector } from '../../hooks/useStore';
import { useTeammates } from './client';
import { newsOf } from './teammateNews';

/** The dot of a teammate's row, on the way to the list. Tells the sidebar once there is a teammate. */
export function TeammatesDot({ onTeam }: { onTeam: () => void }) {
  const teammates = useTeammates((all) => all.teammates);
  const isTeam = teammates.length > 0;
  useEffect(() => {
    if (isTeam) onTeam();
  }, [isTeam, onTeam]);
  const says = useStoreSelector((state) => {
    const news = teammates.map(({ id }) => newsOf(state, id));
    if (news.some(({ asking }) => asking)) return 'Waits for you';
    return news.some(({ unread }) => unread) ? 'Unread' : undefined;
  });
  return says && <StateDot asking={says !== 'Unread'} label={says} />;
}
