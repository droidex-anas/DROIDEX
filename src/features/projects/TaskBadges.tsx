import { GitPullRequest, Worktree } from '@droidex/icons';
import type { ProjectWorkerState, ProviderKind } from '@droidex/protocol';
import { shallowEqual, useStoreSelector } from '../../hooks/useStore';
import { openExternal } from '../../lib/onboarding';
import { ModelIcon, shortModelName } from '../../components/ModelIcon';
import { Chip } from '../../components/ui/Chip';
import { Tooltip } from '../../components/ui/Tooltip';
import {
  PROVIDER_LABELS,
  PROVIDER_MARKS,
  providerModelCatalog,
} from '../providers/providerIdentity';
import type { ShownTaskState } from './taskGroups';

type State = ShownTaskState | ProjectWorkerState;

// Colour is kept for what moves (running) and what waits on the user.
const STATE_WORD: Record<State, { label: string; className: string }> = {
  planned: { label: 'Up next', className: 'text-muted' },
  queued: { label: 'Queued', className: 'text-muted' },
  working: { label: 'Running', className: 'text-accent' },
  checking: { label: 'Lead checking', className: 'text-muted' },
  'waiting on you': { label: 'Needs you', className: 'text-warning' },
  paused: { label: 'Paused', className: 'text-muted' },
  done: { label: 'Done', className: 'text-muted' },
  stopped: { label: 'Stopped', className: 'text-muted' },
};

/** Where a task or worker stands, as one inline word. */
export function StateWord({ state }: { state: State }) {
  const word = STATE_WORD[state];
  return <span className={`shrink-0 ${word.className}`}>{word.label}</span>;
}

function pullRequestNumber(url: string): string | undefined {
  return /\/pull\/(\d+)/.exec(url)?.[1];
}

/** Opens a worker's pull request on GitHub. */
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

/** A worker that works in another worker's checkout, such as a reviewer on the builder's. */
export function SharedWorktreeMark({ from }: { from: string }) {
  return (
    <span className="flex shrink-0 items-center gap-1 text-caption text-muted">
      <Worktree aria-hidden="true" className="size-icon-sm" />
      Shared with {from}
    </span>
  );
}

/**
 * A model's name short enough for a row: DroidProxy's prefix, a trailing
 * bracketed or parenthesised qualifier, and a raw id's namespace come off.
 */
export function shortModel(name: string): string {
  const short = shortModelName(name);
  const qualifier = short.search(/\s[[(]/);
  const trimmed = qualifier > 0 ? short.slice(0, qualifier) : short;
  return trimmed.includes(' ') ? trimmed : (trimmed.split(':').at(-1) ?? trimmed);
}

/** The model's catalog name, or its id when the catalog no longer lists it. */
export function useModelName(provider: ProviderKind, modelId: string | undefined) {
  const { models, statuses } = useStoreSelector(
    (state) => ({ models: state.models, statuses: state.providerStatuses }),
    shallowEqual,
  );
  if (!modelId) return undefined;
  return (
    providerModelCatalog(provider, models, statuses).find((entry) => entry.id === modelId)
      ?.displayName ?? modelId
  );
}

/** The harness mark and a short model name, such as "Codex · GPT-5"; the full name shows on hover. */
export function WorkerHarness({
  provider,
  modelId,
}: {
  provider: ProviderKind;
  modelId: string | undefined;
}) {
  const model = useModelName(provider, modelId);
  const harness = PROVIDER_LABELS[provider];
  return (
    // Positioned and hit-testable, so the name shows even on a row that opens something else.
    <Tooltip
      label={model ? `${harness} · ${model}` : harness}
      className="pointer-events-auto relative flex min-w-0"
    >
      <span className="flex min-w-0 items-center gap-1.5 text-caption text-muted">
        <ModelIcon provider={PROVIDER_MARKS[provider]} size={12} />
        <span className="truncate">{model ? `${harness} · ${shortModel(model)}` : harness}</span>
      </span>
    </Tooltip>
  );
}
