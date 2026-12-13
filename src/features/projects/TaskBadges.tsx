import { GitPullRequest } from '@droidex/icons';
import type { ProjectTaskState, ProviderKind } from '@droidex/protocol';
import { shallowEqual, useStoreSelector } from '../../hooks/useStore';
import { openExternal } from '../../lib/onboarding';
import { ModelIcon } from '../../components/ModelIcon';
import { Badge } from '../../components/ui/Badge';
import { Chip } from '../../components/ui/Chip';
import {
  PROVIDER_LABELS,
  PROVIDER_MARKS,
  providerModelCatalog,
} from '../providers/providerIdentity';

const STATE_TONE = {
  planned: 'neutral',
  queued: 'neutral',
  working: 'accent',
  'waiting on you': 'warning',
  paused: 'warning',
  done: 'success',
} as const satisfies Record<ProjectTaskState, string>;

const STATE_LABEL: Record<ProjectTaskState, string> = {
  planned: 'Planned',
  queued: 'Queued',
  working: 'Working',
  'waiting on you': 'Waiting on you',
  paused: 'Paused',
  done: 'Done',
};

export function TaskStateBadge({ state }: { state: ProjectTaskState }) {
  return <Badge tone={STATE_TONE[state]}>{STATE_LABEL[state]}</Badge>;
}

function pullRequestNumber(url: string): string | undefined {
  return /\/pull\/(\d+)/.exec(url)?.[1];
}

/** Opens a task's pull request on GitHub. */
export function PullRequestChip({ url }: { url: string }) {
  const number = pullRequestNumber(url);
  return (
    <Chip
      icon={GitPullRequest}
      title={url}
      aria-label={number ? `Open pull request #${number}` : 'Open pull request'}
      onClick={() => {
        void openExternal(url);
      }}
      className="shrink-0"
    >
      {number ? `#${number}` : 'PR'}
    </Chip>
  );
}

/** A task's pull request named inside a row that opens something else. */
export function PullRequestMark({ url }: { url: string }) {
  const number = pullRequestNumber(url);
  return (
    <span className="flex shrink-0 items-center gap-1 text-caption text-muted">
      <GitPullRequest aria-hidden="true" className="size-icon-sm" />
      {number ? `#${number}` : 'Pull request'}
    </span>
  );
}

/** The harness mark and model a task runs on, such as "Codex · GPT-5". */
export function WorkerHarness({
  provider,
  modelId,
}: {
  provider: ProviderKind;
  modelId: string | undefined;
}) {
  const { models, statuses } = useStoreSelector(
    (state) => ({ models: state.models, statuses: state.providerStatuses }),
    shallowEqual,
  );
  const model = modelId
    ? (providerModelCatalog(provider, models, statuses).find((entry) => entry.id === modelId)
        ?.displayName ?? modelId)
    : undefined;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-caption text-muted">
      <ModelIcon provider={PROVIDER_MARKS[provider]} size={12} />
      <span className="truncate">
        {model ? `${PROVIDER_LABELS[provider]} · ${model}` : PROVIDER_LABELS[provider]}
      </span>
    </span>
  );
}
