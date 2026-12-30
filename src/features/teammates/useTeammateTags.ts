import { useEffect, useState } from 'react';
import type { SkillInfo } from '@droidex/protocol';

/**
 * The teammates to tag in a prompt. They are here before a menu opens, so it does not grow
 * under the pointer; the code that knows them stays out of what the app loads first.
 */
export function useTeammateTags(): SkillInfo[] {
  const [tags, setTags] = useState<SkillInfo[]>([]);
  useEffect(() => {
    const watching = import('./client').then(({ watchTeammateTags }) => watchTeammateTags(setTags));
    return () => {
      void watching.then((stop) => {
        stop();
      });
    };
  }, []);
  return tags;
}
