import { CircleAlert, Plus, RefreshCw } from '@droidex/icons';
import { AnimatePresence } from 'framer-motion';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { McpServerGroup, McpServerInfo, McpServerInput } from '@droidex/protocol';
import type { McpServerActions } from '../features/mcp-servers/McpServerRow';
import { ConnectorSection } from '../features/mcp-servers/connectors/ConnectorSection';
import {
  useConnectorRequests,
  type ConnectorRequests,
} from '../features/mcp-servers/connectors/useConnectorRequests';
import { McpServerList } from '../features/mcp-servers/McpServerList';
import { StartTokensStrip } from '../features/mcp-servers/StartTokensStrip';
import { SkillsSettings } from '../features/skills/SkillsSettings';
import { bridge } from '../lib/bridge';
import {
  addMcpServer,
  authenticateMcpServer,
  listEveryMcpServer,
  removeMcpServer,
  switchMcpServers,
} from '../lib/commands';
import { AddMcpServerDialog } from './McpServerForm';
import { Button } from './ui/Button';
import { PageHeader } from './ui/Page';
import { SectionHeader } from './ui/SectionHeader';
import { Tabs } from './ui/SegmentedControl';

let requestSequence = 0;
const nextRequestId = () => `mcp-${Date.now().toString(36)}-${String(++requestSequence)}`;
const UNCONFIRMED_CHANGE =
  'The agent runtime restarted before confirming this change. The list shows its current state.';

interface ActiveRequest {
  requestId: string;
  isMutation: boolean;
  isAnswered: boolean;
}

interface Listing {
  servers: McpServerInfo[];
  groups: McpServerGroup[];
  chatsBehind: number;
  chatsPendingRestart: number;
}

const NOTHING_LISTED: Listing = { servers: [], groups: [], chatsBehind: 0, chatsPendingRestart: 0 };

const VIEWS = [
  { value: 'servers', label: 'MCP servers' },
  { value: 'skills', label: 'Skills' },
] as const;
const VIEW_PANEL = 'loaded-into-chats';
const viewTabId = (view: string) => `${VIEW_PANEL}-${view}`;

/** What harnesses load into a chat: their MCP servers, and their skills. */
export function McpServersSettings({ cwd }: { cwd?: string }) {
  const [view, setView] = useState<(typeof VIEWS)[number]['value']>('servers');
  return (
    <>
      <Tabs
        size="md"
        label="What chats load"
        options={VIEWS}
        value={view}
        onChange={setView}
        tabId={viewTabId}
        panelId={VIEW_PANEL}
        className="mb-6"
      />
      <div id={VIEW_PANEL} role="tabpanel" aria-labelledby={viewTabId(view)}>
        {/* Kept while hidden: a sign-in waits here for its browser page and its answer. */}
        <div hidden={view !== 'servers'}>
          <ServersView cwd={cwd} />
        </div>
        {view === 'skills' && <SkillsSettings cwd={cwd} />}
      </div>
    </>
  );
}

function ServersView({ cwd }: { cwd?: string }) {
  const [listing, setListing] = useState(NOTHING_LISTED);
  const [isLoading, setIsLoading] = useState(true);
  const [isMutating, setIsMutating] = useState(false);
  const [isRestarting, setIsRestarting] = useState(false);
  const [error, setError] = useState<string>();
  const activeRequest = useRef<ActiveRequest | undefined>(undefined);
  const listedCwd = useRef(cwd);
  const connectors = useConnectorRequests();

  const start = useCallback((mutation: boolean, send: (requestId: string) => void) => {
    const requestId = nextRequestId();
    activeRequest.current = { requestId, isMutation: mutation, isAnswered: false };
    setError(undefined);
    if (mutation) setIsMutating(true);
    else setIsLoading(true);
    send(requestId);
  }, []);

  const list = useCallback(
    (refresh: boolean) => {
      start(false, (requestId) => {
        listEveryMcpServer(requestId, refresh, cwd);
      });
    },
    [cwd, start],
  );

  useEffect(() => {
    const unsubscribe = bridge.subscribe((event) => {
      const request = activeRequest.current;
      if (!request || !('requestId' in event) || event.requestId !== request.requestId) return;
      if (event.type === 'mcp.authRequested' && event.authUrl) {
        void window.droidex?.openExternal(event.authUrl);
        return;
      }
      if (event.type === 'mcp.error') {
        request.isAnswered = true;
        setError(event.message);
        setIsRestarting(false);
        setIsLoading(false);
        setIsMutating(false);
        return;
      }
      if (event.type !== 'mcp.catalog') return;
      request.isAnswered = true;
      const { servers, groups = [], chatsBehind = 0, chatsPendingRestart = 0 } = event;
      setListing({ servers, groups, chatsBehind, chatsPendingRestart });
      setIsRestarting(false);
      setIsLoading(groups.some(({ state }) => state === 'loading'));
      setIsMutating(false);
    });
    // A new cwd means a new catalog; drop the old rows so they never read as
    // the new folder's servers while the list is loading.
    if (listedCwd.current !== cwd) {
      listedCwd.current = cwd;
      setListing(NOTHING_LISTED);
    }
    // A replaced sidecar never answers what the old one was handling, so read
    // its catalog afresh. A lost change is not replayed: it may have applied.
    const unsubscribeReplaced = bridge.subscribeRuntimeReplaced((_, resentRequestIds) => {
      const request = activeRequest.current;
      if (request && resentRequestIds.has(request.requestId)) return;
      const isChangeUnconfirmed = request?.isMutation === true && !request.isAnswered;
      list(false);
      if (isChangeUnconfirmed) setError(UNCONFIRMED_CHANGE);
    });
    list(false);
    return () => {
      unsubscribe();
      unsubscribeReplaced();
    };
  }, [cwd, list]);

  return (
    <McpServersSection
      {...listing}
      isLoading={isLoading}
      isMutating={isMutating}
      isRestarting={isRestarting}
      error={error}
      connectors={connectors}
      onRefresh={() => {
        list(true);
      }}
      onAdd={(server) => {
        start(true, (requestId) => {
          addMcpServer(requestId, server, cwd);
        });
      }}
      onRestart={() => {
        setIsRestarting(true);
        start(true, (requestId) => {
          switchMcpServers(requestId, { targets: [], enabled: true, restartOpenChats: true }, cwd);
        });
      }}
      actions={{
        onRemove: (serverName) => {
          if (!window.confirm(`Remove the user MCP server “${serverName}”?`)) return;
          start(true, (requestId) => {
            removeMcpServer(requestId, serverName, cwd);
          });
        },
        onSwitch: (targets, enabled) => {
          start(true, (requestId) => {
            switchMcpServers(requestId, { targets, enabled }, cwd);
          });
        },
        onAuthenticate: (serverName) => {
          start(true, (requestId) => {
            authenticateMcpServer(requestId, serverName, cwd);
          });
        },
      }}
    />
  );
}

interface McpServersSectionProps extends Listing {
  isLoading: boolean;
  isMutating: boolean;
  /** The user has asked for the open chats to restart. */
  isRestarting: boolean;
  error?: string;
  connectors: ConnectorRequests;
  onRefresh: () => void;
  onAdd: (server: McpServerInput) => void;
  onRestart: () => void;
  actions: McpServerActions;
}

export function McpServersSection(props: McpServersSectionProps) {
  const [isAdding, setIsAdding] = useState(false);
  const addStarted = useRef(false);

  useEffect(() => {
    if (!isAdding || !addStarted.current || props.isMutating) return;
    if (!props.error) setIsAdding(false);
    addStarted.current = false;
  }, [isAdding, props.error, props.isMutating]);

  return (
    <div>
      <PageHeader
        title="MCP servers"
        description="The tools your DROIDEX chats load. Turning one off here leaves each harness’s own settings as they are."
        actions={
          <>
            <Button
              variant="ghost"
              icon={RefreshCw}
              loading={props.isLoading}
              onClick={props.onRefresh}
              disabled={props.isLoading || props.isMutating}
              aria-label="Refresh MCP servers"
            />
            <Button
              icon={Plus}
              onClick={() => {
                setIsAdding(true);
              }}
            >
              Add server
            </Button>
          </>
        }
      />

      {props.error && (
        <div className="mb-6 flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2.5 text-body text-primary">
          <CircleAlert className="mt-0.5 size-icon-md shrink-0 text-warning" />
          <span className="text-pretty">{props.error}</span>
        </div>
      )}

      <ConnectorSection
        servers={props.servers}
        group={props.groups.find(({ owner }) => owner === 'connector')}
        requests={props.connectors}
        onSwitch={props.actions.onSwitch}
      />

      <SectionHeader title="Added to every new chat" />
      <StartTokensStrip servers={props.servers} groups={props.groups} />
      <RestartNotice
        chatsBehind={props.chatsBehind}
        chatsPendingRestart={props.chatsPendingRestart}
        isRestarting={props.isRestarting}
        onRestart={props.onRestart}
      />

      <McpServerList servers={props.servers} groups={props.groups} actions={props.actions} />

      <AnimatePresence>
        {isAdding && (
          <AddMcpServerDialog
            disabled={props.isMutating}
            serverError={props.error}
            onCancel={() => {
              if (!props.isMutating) setIsAdding(false);
            }}
            onAdd={(server) => {
              addStarted.current = true;
              props.onAdd(server);
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

// Always there and always as tall, so the list under it never moves.
function RestartNotice({
  chatsBehind,
  chatsPendingRestart,
  isRestarting,
  onRestart,
}: {
  chatsBehind: number;
  chatsPendingRestart: number;
  isRestarting: boolean;
  onRestart: () => void;
}) {
  let text = 'Changes apply to new chats.';
  if (chatsBehind > 0 && chatsPendingRestart === chatsBehind)
    text = 'Open chats restart when you send their next message. They keep their history.';
  else if (chatsBehind > 0)
    text =
      chatsBehind === 1
        ? 'Changes apply to new chats. One open chat still has its old servers.'
        : `Changes apply to new chats. ${String(chatsBehind)} open chats still have their old servers.`;
  return (
    <div className="mb-6 mt-2 flex min-h-control-md items-center gap-3">
      <p role="status" className="min-w-0 flex-1 text-pretty text-caption text-muted">
        {text}
      </p>
      {chatsBehind > chatsPendingRestart && (
        <Button size="sm" loading={isRestarting} disabled={isRestarting} onClick={onRestart}>
          {chatsBehind === 1 ? 'Restart it' : 'Restart them'}
        </Button>
      )}
    </div>
  );
}
