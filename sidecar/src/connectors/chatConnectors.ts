import { normalizeMcpServerName } from '../automations/permissionPolicy.js';
import type { NormalizedEvent } from '../normalize.js';
import type { ProviderInteractions } from '../providers/interactions.js';

/** The connected services of one chat. */
export interface ChatConnectors {
  /** The servers it was given. Each asks the user itself, so its harness need not. */
  names: readonly string[];
  /** What the services left out are called, because they need the user to sign in again. */
  missing: readonly string[];
}

/**
 * A chat's interactions, with its harness's own question about a connector's tool
 * answered: the connector asks by what the tool does, so the user is asked once.
 */
export function connectorInteractions(
  interactions: ProviderInteractions,
  given: ChatConnectors | undefined,
): ProviderInteractions {
  if (!given?.names.length) return interactions;
  const isOwn = ({ serverName }: { serverName: string }) =>
    given.names.includes(normalizeMcpServerName(serverName));
  return {
    ...interactions,
    requestApproval: (approval) =>
      approval.mcpTools?.length && approval.mcpTools.every(isOwn)
        ? Promise.resolve(approval.signal?.aborted ? 'cancel' : 'proceed_once')
        : interactions.requestApproval(approval),
  };
}

/** A harness reports only the servers it was given, so what was left out joins its list. */
export function withMissingConnectors(
  event: NormalizedEvent,
  given: ChatConnectors | undefined,
): NormalizedEvent {
  return event.failedMcpServers && given?.missing.length
    ? { ...event, failedMcpServers: [...event.failedMcpServers, ...given.missing] }
    : event;
}
