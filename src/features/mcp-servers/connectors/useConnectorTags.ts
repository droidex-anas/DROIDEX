import { useEffect, useState } from 'react';
import type { ProviderKind, SkillInfo } from '@droidex/protocol';

import { connectorTag, isTaggable } from '../../../lib/appTools';
import { bridge } from '../../../lib/bridge';
import { listTaggableServers } from '../../../lib/commands';

const NO_TAGS: SkillInfo[] = [];
let sequence = 0;

/**
 * The services this chat can use, connected here or set up in Droid, to tag in a
 * prompt. They are asked for each time a menu opens, since one may have been
 * connected, switched off or signed out since; until the answer lands the menu
 * shows the last one.
 */
export function useConnectorTags(
  provider: ProviderKind,
  appSessionId: string | null,
  cwd: string | undefined,
  isMenuOpen: boolean,
): SkillInfo[] {
  const chat = `${provider}:${appSessionId ?? ''}:${cwd ?? ''}`;
  const [listed, setListed] = useState({ chat, tags: NO_TAGS });

  useEffect(() => {
    if (!isMenuOpen) return;
    const requestId = `connector-tags-${Date.now().toString(36)}-${String(++sequence)}`;
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type !== 'mcp.catalog' && event.type !== 'mcp.error') return;
      if (event.requestId !== requestId) return;
      const tags =
        event.type === 'mcp.catalog' ? event.servers.filter(isTaggable).map(connectorTag) : NO_TAGS;
      // Most people have none, and then an answer redraws nothing.
      setListed((last) => (tags.length || last.tags.length ? { chat, tags } : last));
    });
    listTaggableServers(requestId, provider, appSessionId, cwd);
    return unsubscribe;
  }, [appSessionId, chat, cwd, isMenuOpen, provider]);

  return listed.chat === chat ? listed.tags : NO_TAGS;
}
