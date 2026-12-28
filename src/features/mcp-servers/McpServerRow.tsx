import { useState } from 'react';
import {
  Automation,
  Books,
  Browser,
  Chat,
  ComputerUse,
  DesignCanvas,
  Lock,
  Mcp,
  Phone,
  type IconComponent,
} from '@droidex/icons';
import type { McpServerInfo, McpSwitchTarget } from '@droidex/protocol';

import { ModelIcon } from '../../components/ModelIcon';
import { Switch } from '../../components/Switch';
import { Button } from '../../components/ui/Button';
import { Collapse } from '../../components/ui/Collapse';
import { cn } from '../../components/ui/cn';
import { RowCaret } from '../../components/ui/Row';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../providers/providerIdentity';
import { connectorHost } from '../../lib/appTools';
import { ConnectorMark } from './connectors/ConnectorMark';
import { RemoveServerDialog } from './RemoveServerDialog';
import {
  everywhere,
  isConnector,
  isOwn,
  isPreset,
  OWN_SERVERS,
  removeVerb,
  serverLabel,
  switchTarget,
  tokenCount,
  tokenRange,
} from './mcpServers';

const OWN_ICONS: Partial<Record<string, IconComponent>> = {
  'droidex-canvas': DesignCanvas,
  'droidex-browser': Browser,
  'droidex-computer': ComputerUse,
  'droidex-simulator': Phone,
  'droidex-library': Books,
  'droidex-automations': Automation,
  'droidex-sessions': Chat,
};

export interface McpServerActions {
  onSwitch: (targets: McpSwitchTarget[], enabled: boolean) => void;
  onRemove: (serverName: string) => void;
  /** Signs DROIDEX in, for the chats of every harness. */
  onSignIn: (serverName: string) => void;
  /** Signs in Droid alone. Only the added servers have it. */
  onSignInDroid?: (serverName: string) => void;
}

/**
 * One server. Its switch covers every harness that loads this very server; the
 * ones with several, and the same server set up in another harness, are under it.
 */
export function McpServerRow({
  server,
  servers,
  actions,
  problem,
  onCancelSignIn,
}: {
  server: McpServerInfo;
  servers: readonly McpServerInfo[];
  actions: McpServerActions;
  /** Why the last thing the user asked of it failed. It shows without opening the row. */
  problem?: string;
  /** Set while it waits for the user to sign in. */
  onCancelSignIn?: () => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const label = serverLabel(server);
  const loads = server.loads ?? [];
  const places = everywhere(servers, server);
  const switchable = places.filter((load) => !load.fixed);
  const isOn = (switchable.length ? switchable : places).some((load) => load.enabled);
  const fixed = switchable.length === 0 ? loads.at(0)?.fixed : undefined;
  const only = places.length === 1 ? places[0] : undefined;

  return (
    <div>
      <div className="flex items-center gap-3 pr-4 transition-colors hover:bg-raised-hover">
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => {
            setIsOpen(!isOpen);
          }}
          className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 text-left focus-visible:-outline-offset-2"
        >
          <span
            className={cn('flex shrink-0 text-muted transition-opacity', !isOn && 'opacity-50')}
          >
            <ServerIcon server={server} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span
                className={cn(
                  'truncate text-body-strong transition-colors',
                  isOn ? 'text-primary' : 'text-muted',
                )}
              >
                {label}
              </span>
              <RowCaret open={isOpen} />
            </span>
            <Summary server={server} fixed={fixed} isSigningIn={onCancelSignIn !== undefined} />
          </span>
          <span
            className={cn(
              'shrink-0 text-caption tabular-nums transition-colors',
              isOn ? 'text-secondary' : 'text-muted/60',
            )}
          >
            {tokenRange(loads)}
          </span>
        </button>
        <RowControl
          server={server}
          label={`${label}${only ? ` in ${PROVIDER_LABELS[only.harness]}` : ' everywhere'}`}
          isOn={isOn}
          switchable={switchable}
          onCancelSignIn={onCancelSignIn}
          actions={actions}
        />
      </div>
      {problem && (
        <p role="alert" className="text-pretty pb-3 pl-11 pr-4 text-caption text-warning">
          {problem}
        </p>
      )}
      <Collapse open={isOpen}>
        <Details server={server} servers={servers} actions={actions} />
      </Collapse>
    </div>
  );
}

function RowControl({
  server,
  label,
  isOn,
  switchable,
  onCancelSignIn,
  actions,
}: {
  server: McpServerInfo;
  label: string;
  isOn: boolean;
  switchable: ReturnType<typeof everywhere>;
  onCancelSignIn?: () => void;
  actions: McpServerActions;
}) {
  if (onCancelSignIn)
    return (
      <Button
        size="sm"
        variant="ghost"
        aria-label={`Cancel signing in to ${serverLabel(server)}`}
        onClick={onCancelSignIn}
      >
        Cancel
      </Button>
    );
  if (server.requiresAuth && (isConnector(server) || isAdded(server)))
    return (
      <Button
        size="sm"
        aria-label={`Sign in to ${serverLabel(server)}`}
        onClick={() => {
          actions.onSignIn(server.name);
        }}
      >
        Sign in
      </Button>
    );
  if (switchable.length > 0)
    return (
      <Switch
        label={label}
        checked={isOn}
        onChange={(enabled) => {
          actions.onSwitch(
            switchable.map((place) => switchTarget(place.server, place.harness)),
            enabled,
          );
        }}
      />
    );
  return (
    <span className="flex w-10 shrink-0 justify-center text-muted">
      <Lock className="size-icon-sm" aria-hidden="true" />
    </span>
  );
}

function ServerIcon({ server }: { server: McpServerInfo }) {
  if (isConnector(server)) return <ConnectorMark host={connectorHost(server)} />;
  const Icon = (isOwn(server) ? OWN_ICONS[server.name] : undefined) ?? Mcp;
  return <Icon className="size-icon-md" aria-hidden="true" />;
}

/** Added through DROIDEX, or with Droid's own command: the same file either way. */
const isAdded = (server: McpServerInfo) => server.owner === 'shared';

/** Its entry in the settings file cannot be used, or read at all. */
const isBroken = ({ status, loads = [] }: McpServerInfo) =>
  status === 'failed' && loads.every(({ fixed }) => fixed !== undefined);

function about(server: McpServerInfo): string | undefined {
  if (isOwn(server)) return OWN_SERVERS[server.name]?.about;
  if (isConnector(server)) return server.status === 'connected' ? 'Connected' : undefined;
  return server.origin;
}

/** The line under the name: what it is or where it is from, then how it stands. */
function Summary({
  server,
  fixed,
  isSigningIn,
}: {
  server: McpServerInfo;
  fixed?: string;
  isSigningIn: boolean;
}) {
  const loads = server.loads ?? [];
  const off = loads.filter((load) => !load.enabled);
  const parts = [
    about(server),
    server.status === 'connected' && server.toolCount
      ? `${String(server.toolCount)} ${server.toolCount === 1 ? 'tool' : 'tools'}`
      : '',
    server.status === 'connected' && asksFirst(server).length > 0
      ? `${String(asksFirst(server).length)} ask you first`
      : '',
    fixed,
    !fixed && off.length > 0 && off.length < loads.length
      ? `Off in ${off.map(({ harness }) => PROVIDER_LABELS[harness]).join(', ')}`
      : '',
  ].filter(Boolean);
  const waiting = isSigningIn ? 'Finish signing in in your browser' : statusProblem(server);
  const problem = fixed ? undefined : waiting;
  return (
    <span className="mt-0.5 block text-pretty text-caption tabular-nums text-muted">
      {parts.join(' · ')}
      {problem && (
        <>
          {parts.length > 0 && ' · '}
          <span
            className={
              server.status === 'failed' && !server.requiresAuth ? 'text-warning' : undefined
            }
          >
            {problem}
          </span>
        </>
      )}
    </span>
  );
}

const asksFirst = ({ tools = [] }: McpServerInfo) => tools.filter((tool) => tool.asksFirst);

function statusProblem({ status, requiresAuth }: McpServerInfo): string | undefined {
  if (requiresAuth) return 'Needs sign-in';
  if (status === 'failed') return 'Could not connect';
  if (status === 'connecting') return 'Still connecting';
  if (status === 'disconnected') return 'Not connected';
  return undefined;
}

function Details({
  server,
  servers,
  actions,
}: {
  server: McpServerInfo;
  servers: readonly McpServerInfo[];
  actions: McpServerActions;
}) {
  const [isRemoving, setIsRemoving] = useState(false);
  const places = everywhere(servers, server);
  const added = isAdded(server);
  const canSignInDroid =
    added && !server.connector && (server.serverType === 'http' || server.serverType === 'sse');
  const canRemove =
    isConnector(server) ||
    (added && server.source === 'user' && !server.isManaged && !isBroken(server));
  const label = serverLabel(server);
  return (
    <div className="space-y-4 pb-4 pl-11 pr-4 pt-1">
      {server.error && <p className="text-pretty text-caption text-warning">{server.error}</p>}
      {isConnector(server) && !isPreset(server) && (
        <p className="text-caption text-muted">{server.origin}</p>
      )}
      {places.length > 1 && (
        <div>
          {places.map((place) => (
            <div
              key={`${place.server.owner ?? ''}:${place.harness}:${place.server.plugin ?? ''}:${place.server.name}`}
              className="flex min-h-control-md items-center gap-3"
            >
              <span className="flex shrink-0 text-muted">
                <ModelIcon provider={PROVIDER_MARKS[place.harness]} size={14} />
              </span>
              <span className="min-w-0 flex-1 truncate text-body text-secondary">
                {PROVIDER_LABELS[place.harness]}
                <span className="text-caption text-muted"> {placeNote(server, place)}</span>
              </span>
              {place.startTokens !== undefined && (
                <span className="shrink-0 text-caption tabular-nums text-muted">
                  {tokenCount(place.startTokens, { measured: place.measured })}
                </span>
              )}
              <Switch
                label={`${label} in ${PROVIDER_LABELS[place.harness]}, ${place.server.origin ?? ''}`}
                checked={place.enabled}
                disabled={place.fixed !== undefined}
                onChange={(enabled) => {
                  actions.onSwitch([switchTarget(place.server, place.harness)], enabled);
                }}
              />
            </div>
          ))}
        </div>
      )}
      <ToolNames server={server} />
      {(canRemove || canSignInDroid) && (
        <div className="flex flex-wrap gap-2">
          {canSignInDroid && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                actions.onSignInDroid?.(server.name);
              }}
            >
              Sign in for Droid only
            </Button>
          )}
          {canRemove && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setIsRemoving(true);
              }}
            >
              {removeVerb(server)}
            </Button>
          )}
        </div>
      )}
      {isRemoving && (
        <RemoveServerDialog
          server={server}
          onCancel={() => {
            setIsRemoving(false);
          }}
          onConfirm={() => {
            setIsRemoving(false);
            actions.onRemove(server.name);
          }}
        />
      )}
    </div>
  );
}

/** A connector's tools go by what they need from the user, since DROIDEX is what asks. */
function ToolNames({ server }: { server: McpServerInfo }) {
  const { tools = [] } = server;
  if (!tools.length) return null;
  const names = (listed: typeof tools) => listed.map(({ name }) => name).join(', ');
  if (!isConnector(server))
    return <p className="text-pretty text-caption text-muted">{names(tools)}</p>;
  const groups = [
    { title: 'Run on their own', listed: tools.filter((tool) => !tool.asksFirst) },
    { title: 'Ask you first', listed: asksFirst(server) },
  ].filter(({ listed }) => listed.length > 0);
  return groups.map(({ title, listed }) => (
    <div key={title}>
      <p className="text-label text-secondary">{title}</p>
      <p className="mt-1 text-pretty text-caption text-muted">{names(listed)}</p>
    </div>
  ));
}

// What sets one place apart from the others with the same server.
function placeNote(
  server: McpServerInfo,
  place: ReturnType<typeof everywhere>[number],
): string | undefined {
  if (place.fixed) return place.fixed;
  if (place.server !== server) return place.server.origin;
  if (place.note) return place.note;
  if (isOwn(server) && server.name === 'droidex-canvas') return 'Canvas chats always keep it';
  return undefined;
}
