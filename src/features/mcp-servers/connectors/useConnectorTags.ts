import { useEffect, useState } from 'react';
import type { ProviderKind, SkillInfo } from '@droidex/protocol';

import { connectorTag } from '../../../lib/appTools';
import { bridge } from '../../../lib/bridge';
import { listChatConnectors } from '../../../lib/commands';

const NO_TAGS: SkillInfo[] = [];
let sequence = 0;

/**
 * The connected services this chat can use, to tag in a prompt. They are asked
 * for each time a menu opens, since one may have been connected, switched off or
 * signed out since; until the answer lands the menu shows the last one.
 */
export function useConnectorTags(
  provider: ProviderKind,
  appSessionId: string | null,
  isMenuOpen: boolean,
): SkillInfo[] {
  const chat = `${provider}:${appSessionId ?? ''}`;
  const [listed, setListed] = useState({ chat, tags: NO_TAGS });

  useEffect(() => {
    if (!isMenuOpen) return;
    const requestId = `connector-tags-${Date.now().toString(36)}-${String(++sequence)}`;
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type !== 'mcp.catalog' && event.type !== 'mcp.error') return;
      if (event.requestId !== requestId) return;
      const tags = event.type === 'mcp.catalog' ? event.servers.map(connectorTag) : NO_TAGS;
      // Most people have none, and then an answer redraws nothing.
      setListed((last) => (tags.length || last.tags.length ? { chat, tags } : last));
    });
    listChatConnectors(requestId, provider, appSessionId);
    return unsubscribe;
  }, [appSessionId, chat, isMenuOpen, provider]);

  return listed.chat === chat ? listed.tags : NO_TAGS;
}
