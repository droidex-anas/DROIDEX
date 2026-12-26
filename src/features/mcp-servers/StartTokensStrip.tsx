import type { McpServerGroup, McpServerInfo, ProviderKind } from '@droidex/protocol';
import { PROVIDER_KINDS } from '@droidex/protocol';

import { ModelIcon } from '../../components/ModelIcon';
import { Card } from '../../components/ui/Card';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../providers/providerIdentity';
import { startTokens, tokenCount } from './mcpServers';

/** What the servers add to a new chat, one figure per installed harness. */
export function StartTokensStrip({
  servers,
  groups,
}: {
  servers: readonly McpServerInfo[];
  groups: readonly McpServerGroup[];
}) {
  const shown = PROVIDER_KINDS.filter((kind) => {
    const state = groups.find(({ owner }) => owner === kind)?.state;
    return state !== 'missing';
  });
  return (
    <Card padded className="grid grid-cols-3 gap-x-4 gap-y-6 lg:grid-cols-5">
      {shown.map((kind) => (
        <HarnessTotal
          key={kind}
          kind={kind}
          servers={servers}
          isLoading={isPending(groups, kind)}
          hasFailed={groups.some(({ owner, state }) => owner === kind && state === 'failed')}
        />
      ))}
    </Card>
  );
}

// DROIDEX's own servers count towards every harness, so both must have answered.
const isPending = (groups: readonly McpServerGroup[], kind: ProviderKind) =>
  groups.length === 0 ||
  groups.some(({ owner, state }) => (owner === kind || owner === 'droidex') && state === 'loading');

function HarnessTotal({
  kind,
  servers,
  isLoading,
  hasFailed,
}: {
  kind: ProviderKind;
  servers: readonly McpServerInfo[];
  isLoading: boolean;
  /** Its own servers could not be listed, so they are missing from the figure. */
  hasFailed: boolean;
}) {
  const { now, before, isComplete, isBaselineComplete } = startTokens(servers, kind);
  const isCounted = isComplete && !hasFailed;
  return (
    <div>
      <div className="flex items-center gap-2 whitespace-nowrap text-caption text-secondary">
        <span className="flex shrink-0 text-muted">
          <ModelIcon provider={PROVIDER_MARKS[kind]} size={14} />
        </span>
        {PROVIDER_LABELS[kind]}
      </div>
      <div className="mt-1.5 text-heading tabular-nums text-primary">
        {isLoading ? (
          <span
            className="skeleton-block inline-block h-3.5 w-14 align-middle"
            aria-label="Counting"
          />
        ) : (
          tokenCount(now, { isComplete: isCounted })
        )}
      </div>
      <div className="mt-0.5 text-caption tabular-nums text-muted">
        {!isLoading && (before !== now || isBaselineComplete !== isComplete)
          ? `was ${tokenCount(before, { isComplete: isBaselineComplete && !hasFailed })}`
          : 'tokens'}
      </div>
    </div>
  );
}
