import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProviderKind, SkillInfo } from '@droidex/protocol';

import type { TaggableService } from './taggableServices';

const NONE: TaggableService[] = [];

// The composer loads with the app, and few of its menus list a service.
const loadServices = () => import('./taggableServices');

/**
 * The services to tag in a prompt, connected here or set up in Droid. They are asked for
 * each time a menu opens, since one may have been connected, switched off or signed out
 * since; until the answer lands the menu shows the last one. One this chat cannot use yet is
 * listed too, and `pick` has it made ready before it becomes a tag.
 */
export function useConnectorTags(
  provider: ProviderKind,
  appSessionId: string | null,
  cwd: string | undefined,
  isMenuOpen: boolean,
) {
  const chat = `${provider}:${appSessionId ?? ''}:${cwd ?? ''}`;
  const [listed, setListed] = useState({ chat, services: NONE });
  const shownChat = useRef<string | null>(chat);

  useEffect(() => {
    shownChat.current = chat;
    return () => {
      shownChat.current = null;
    };
  }, [chat]);

  useEffect(() => {
    if (!isMenuOpen) return;
    let stop: (() => void) | undefined;
    let isClosed = false;
    void loadServices().then(({ listServices }) => {
      if (isClosed) return;
      stop = listServices({ provider, appSessionId, cwd }, (services) => {
        // Most people have none, and then an answer redraws nothing.
        setListed((last) => (services.length || last.services.length ? { chat, services } : last));
      });
    });
    return () => {
      isClosed = true;
      stop?.();
    };
  }, [appSessionId, chat, cwd, isMenuOpen, provider]);

  const services = listed.chat === chat ? listed.services : NONE;
  const tags = useMemo(() => services.map(({ tag }) => tag), [services]);

  /** Hands over the tag for a row, once this chat can use its service. */
  const pick = (row: SkillInfo, stage: (tag: SkillInfo) => void) => {
    const service = services.find(({ tag }) => tag.filePath === row.filePath);
    if (!service || service.isReady) {
      stage(row);
      return;
    }
    void loadServices().then(({ prepareTag }) =>
      prepareTag(service, { provider, appSessionId, cwd }, (tag) => {
        if (shownChat.current !== chat) return false;
        stage(tag);
        return true;
      }),
    );
  };

  return { tags, pick };
}
