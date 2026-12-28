import { useEffect, useMemo, useRef, useState } from 'react';
import type { McpServerInfo, ProviderKind, SkillInfo } from '@droidex/protocol';

import { connectorTag, isTaggable } from '../../../lib/appTools';
import { bridge } from '../../../lib/bridge';
import { listTaggableServers } from '../../../lib/commands';
import { toast } from '../../../lib/toast';

const NONE: McpServerInfo[] = [];
let sequence = 0;

/** Whether the chat can use it as it is, so that a tag for it means something. */
const isReady = ({ status }: McpServerInfo) => status === 'connected' || status === 'unchecked';

/**
 * The services to tag in a prompt, connected here or set up in Droid. They are asked for
 * each time a menu opens, since one may have been connected, switched off or signed out
 * since; until the answer lands the menu shows the last one. One this chat cannot use yet is
 * listed too, and `prepare` does what it needs before it becomes a tag.
 */
export function useConnectorTags(
  provider: ProviderKind,
  appSessionId: string | null,
  cwd: string | undefined,
  isMenuOpen: boolean,
) {
  const chat = `${provider}:${appSessionId ?? ''}:${cwd ?? ''}`;
  const [listed, setListed] = useState({ chat, servers: NONE });
  const shownChat = useRef<string | null>(chat);

  useEffect(() => {
    shownChat.current = chat;
    return () => {
      shownChat.current = null;
    };
  }, [chat]);

  useEffect(() => {
    if (!isMenuOpen) return;
    const requestId = `connector-tags-${Date.now().toString(36)}-${String(++sequence)}`;
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type !== 'mcp.catalog' && event.type !== 'mcp.error') return;
      if (event.requestId !== requestId) return;
      const servers = event.type === 'mcp.catalog' ? event.servers.filter(isTaggable) : NONE;
      // Most people have none, and then an answer redraws nothing.
      setListed((last) => (servers.length || last.servers.length ? { chat, servers } : last));
    });
    listTaggableServers(requestId, provider, appSessionId, cwd);
    return unsubscribe;
  }, [appSessionId, chat, cwd, isMenuOpen, provider]);

  const servers = listed.chat === chat ? listed.servers : NONE;
  const tags = useMemo(() => servers.map(connectorTag), [servers]);
  const unready = ({ filePath }: SkillInfo) =>
    servers.find((server) => !isReady(server) && connectorTag(server).filePath === filePath);

  const prepare = async (row: SkillInfo, stage: (tag: SkillInfo) => void) => {
    const server = unready(row);
    if (!server) return;
    const label = row.displayName ?? row.name;
    try {
      const { prepareService } = await import('./prepareService');
      const done = await prepareService(server, label, { provider, appSessionId, cwd });
      if (done.isCancelled) return;
      if (!done.server)
        toast.info(
          `${label} is connected. This chat keeps the tools it began with, so start a new one to use it.`,
        );
      else if (!isReady(done.server)) toast.error(`${label} cannot be used in this chat yet.`);
      else if (shownChat.current === chat) stage(connectorTag(done.server));
      else toast.success(`${label} is connected.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  return { tags, needsPreparing: (row: SkillInfo) => unready(row) !== undefined, prepare };
}
