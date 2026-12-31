import { useEffect, useState } from 'react';
import type { SkillInfo } from '@droidex/protocol';
import { loadMentionTag, loadTaggedFace } from './lazyFaces';

// Those of the last mount, so the next one starts with them.
let knownTags: SkillInfo[] = [];

/**
 * The teammates to tag in a prompt. They are here before a menu opens, so it does not grow
 * under the pointer; the code that knows them stays out of what the app loads first.
 */
export function useTeammateTags(): SkillInfo[] {
  const [tags, setTags] = useState(knownTags);
  useEffect(() => {
    void Promise.allSettled([loadTaggedFace(), loadMentionTag()]);
    const watching = import('./client').then((client) =>
      client.watchTeammateTags((next) => {
        knownTags = next;
        setTags(next);
      }),
    );
    return () => {
      void watching.then((stop) => {
        stop();
      });
    };
  }, []);
  return tags;
}
