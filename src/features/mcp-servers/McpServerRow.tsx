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
  Project,
  type IconComponent,
} from '@droidex/icons';
import type { BotLook, McpServerInfo, McpSwitchTarget } from '@droidex/protocol';

import { BotGlyph } from '../../components/bots/BotGlyph';
import { ModelIcon } from '../../components/ModelIcon';
import { Switch } from '../../components/Switch';
import { Button } from '../../components/ui/Button';
import { Collapse } from '../../components/ui/Collapse';
import { cn } from '../../components/ui/cn';
import { RowCaret } from '../../components/ui/Row';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../providers/providerIdentity';
import {
  everywhere,
  isOwn,
  OWN_SERVERS,
  serverLabel,
  switchTarget,
  tokenCount,
  tokenRange,
} from './mcpServers';

// Any bot's outline will do: this is the server, not the user's own Bot.
const BOT_LOOK: BotLook = {
  shape: 'orb',
  hue: 'blue',
  eyes: 'round',
  head: null,
  face: null,
  tilt: 0,
};

const OWN_ICONS: Partial<Record<string, IconComponent>> = {
  'droidex-canvas': DesignCanvas,
  'droidex-browser': Browser,
  'droidex-computer': ComputerUse,
  'droidex-library': Books,
  'droidex-automations': Automation,
  'droidex-sessions': Chat,
  'droidex-project': Project,
};

export interface McpServerActions {
  onSwitch: (targets: McpSwitchTarget[], enabled: boolean) => void;
  onRemove: (serverName: string) => void;
  onAuthenticate: (serverName: string) => void;
}

/**
 * One server. Its switch covers every harness that loads this very server; the
 * ones with several, and the same server set up in another harness, are under it.
 */
export function McpServerRow({
  server,
  servers,
  actions,
}: {
  server: McpServerInfo;
  servers: readonly McpServerInfo[];
  actions: McpServerActions;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const label = serverLabel(server);
  const loads = server.loads ?? [];
  const places = everywhere(servers, server);
  const switchable = places.filter((load) => !load.fixed);
  const isOn = (switchable.length ? switchable : places).some((load) => load.enabled);
  const fixed = server.fixed ?? (switchable.length === 0 ? loads.at(0)?.fixed : undefined);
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
                  isOn || server.fixed ? 'text-primary' : 'text-muted',
                )}
              >
                {label}
              </span>
              <RowCaret open={isOpen} />
            </span>
            <Summary server={server} fixed={fixed} />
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
        {switchable.length > 0 ? (
          <Switch
            label={`${label}${only ? ` in ${PROVIDER_LABELS[only.harness]}` : ' everywhere'}`}
            checked={isOn}
            onChange={(enabled) => {
              actions.onSwitch(
                switchable.map((place) => switchTarget(place.server, place.harness)),
                enabled,
              );
            }}
          />
        ) : (
          <span className="flex w-10 shrink-0 justify-center text-muted">
            <Lock className="size-icon-sm" aria-hidden="true" />
          </span>
        )}
      </div>
      <Collapse open={isOpen}>
        <Details server={server} servers={servers} actions={actions} />
      </Collapse>
    </div>
  );
}

function ServerIcon({ server }: { server: McpServerInfo }) {
  if (isOwn(server) && server.name === 'droidex-bot') return <BotGlyph look={BOT_LOOK} />;
  const Icon = (isOwn(server) ? OWN_ICONS[server.name] : undefined) ?? Mcp;
  return <Icon className="size-icon-md" aria-hidden="true" />;
}

/** The line under the name: what it is or where it is from, then how it stands. */
function Summary({ server, fixed }: { server: McpServerInfo; fixed?: string }) {
  const loads = server.loads ?? [];
  const off = loads.filter((load) => !load.enabled);
  const parts = [
    isOwn(server) ? OWN_SERVERS[server.name]?.about : server.origin,
    server.status === 'connected' && server.toolCount
      ? `${String(server.toolCount)} ${server.toolCount === 1 ? 'tool' : 'tools'}`
      : '',
    fixed,
    !fixed && off.length > 0 && off.length < loads.length
      ? `Off in ${off.map(({ harness }) => PROVIDER_LABELS[harness]).join(', ')}`
      : '',
  ].filter(Boolean);
  const problem = fixed ? undefined : statusProblem(server);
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
  const places = everywhere(servers, server);
  // Added through DROIDEX, or with Droid's own command: the same file either way.
  const isAdded = server.owner === 'shared';
  const canSignIn = isAdded && (server.serverType === 'http' || server.serverType === 'sse');
  const canRemove =
    isAdded && server.source === 'user' && !server.isManaged && server.status !== 'failed';
  const label = serverLabel(server);
  return (
    <div className="space-y-4 pb-4 pl-11 pr-4 pt-1">
      {server.error && <p className="text-pretty text-caption text-warning">{server.error}</p>}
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
      {server.tools && server.tools.length > 0 && (
        <p className="text-pretty text-caption text-muted">
          {server.tools.map(({ name }) => name).join(', ')}
        </p>
      )}
      {(canRemove || canSignIn) && (
        <div className="flex flex-wrap gap-2">
          {canSignIn && (
            <Button
              size="sm"
              onClick={() => {
                actions.onAuthenticate(server.name);
              }}
            >
              Sign in
            </Button>
          )}
          {canRemove && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                actions.onRemove(server.name);
              }}
            >
              Remove
            </Button>
          )}
        </div>
      )}
    </div>
  );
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
