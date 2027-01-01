import { useEffect, useState } from 'react';
import type { SkillInfo } from '@droidex/protocol';
import { loadMentionTag, loadTaggedFace } from './lazyFaces';

const loadClient = () => import('./client');

export interface TeammateTags {
  /** The teammates on the team. */
  tags: SkillInfo[];
  /** The ready-made ones that are not, each of which joins when it is tagged. */
  offers: SkillInfo[];
}

// Those of the last mount, so the next one starts with them.
let known: TeammateTags = { tags: [], offers: [] };

/**
 * The teammates to tag in a prompt. They are here before a menu opens, so it does not grow
 * under the pointer; the code that knows them stays out of what the app loads first.
 */
export function useTeammateTags(): TeammateTags {
  const [tags, setTags] = useState(known);
  useEffect(() => {
    void Promise.allSettled([loadTaggedFace(), loadMentionTag()]);
    const watching = loadClient().then((client) =>
      client.watchTeammateTags((next) => {
        known = next;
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

/** Puts the ready-made teammate that was picked from the menu on the team. One that is on it stays as it is. */
export function joinTeam({ name }: SkillInfo): void {
  void loadClient().then((client) => {
    client.joinTeam(name);
  });
}
