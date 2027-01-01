import { useEffect, useState } from 'react';
import { useStoreSelector } from '../../hooks/useStore';
import { useTeammates } from './client';
import { FaceAsIcon, TeammatesIcon } from './TeammatesIcon';
import { workOf } from './teammateNews';
import { ANSWER_COMES_MS } from './useStanding';

/** Since when each has been at work, kept while the row is hidden. */
const spells = new Map<string, { since: number; rested?: number }>();

/** The Teammates row's face: whoever has been at work the longest, or the usual one while nobody is. */
export function WorkingFace() {
  const teammates = useTeammates((all) => all.teammates);
  // One string, so it draws again only when who works changes.
  const working = useStoreSelector((state) =>
    teammates.flatMap(({ id }) => (workOf(state, id) ? [id] : [])).join(' '),
  );
  const [shown, setShown] = useState<string>();
  useEffect(() => {
    const now = Date.now();
    const ids = working.split(' ').filter(Boolean);
    for (const [id, spell] of spells) if (!ids.includes(id)) spell.rested ??= now;
    for (const id of ids) {
      const { since = now, rested = now } = spells.get(id) ?? {};
      // A short rest, such as the one before it tells of a job, is part of the same work.
      spells.set(id, { since: now - rested > ANSWER_COMES_MS ? now : since });
    }
    const since = (id: string) => spells.get(id)?.since ?? now;
    const longest = ids.sort((one, other) => since(one) - since(other)).at(0);
    if (longest === shown) return;
    if (shown === undefined) {
      setShown(longest);
      return;
    }
    const timer = setTimeout(() => {
      setShown(longest);
    }, ANSWER_COMES_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [working, shown]);
  const teammate = teammates.find(({ id }) => id === shown);
  if (!teammate) return <TeammatesIcon />;
  return (
    <span role="img" aria-label={`${teammate.name} is working`} className="flex">
      <FaceAsIcon look={teammate.look} mood="working" />
    </span>
  );
}
