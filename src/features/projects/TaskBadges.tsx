import type { ReactNode } from 'react';
import { FileDiff, GitPullRequest } from '@droidex/icons';
import {
  canonicalPrUrl,
  catalogModel,
  type ProjectWorkerView,
  type ProviderKind,
} from '@droidex/protocol';
import { shallowEqual, useStoreSelector } from '../../hooks/useStore';
import type { ChatMetadata, ChatMetadataMap } from '../../lib/chatMetadata';
import { prKind, prKindLabel } from '../../lib/github';
import { describeLink } from '../../lib/linkPresentation';
import { openExternal } from '../../lib/onboarding';
import { shortModelName } from '../../components/ModelIcon';
import { PrStateIcon } from '../../components/environment/GithubIcons';
import { LinkPreviewCard } from '../../components/transcript/LinkPreviewCard';
import { Chip } from '../../components/ui/Chip';
import { Tooltip } from '../../components/ui/Tooltip';
import type { PrChecksRollup } from '../../types/vcs';
import { PROVIDER_LABELS, providerModelCatalog } from '../providers/providerIdentity';
import type { PrWatches } from '../../lib/prWatches';
import { chatPrUrls, shownPullRequest, type ShownPullRequest } from '../../lib/shownPullRequest';
import type { StatusWords } from './statusWords';

/** A task's or worker's status sentence, warm while it waits on the user and shimmering while it runs. */
export function StatusLine({ status }: { status: StatusWords }) {
  const tone = status.live
    ? 'shimmer-text'
    : status.tone === 'warning'
      ? 'text-warning'
      : 'text-muted';
  return <span className={`min-w-0 truncate ${tone}`}>{status.text}</span>;
}

function pullRequestNumber(url: string): string | undefined {
  return /\/pull\/(\d+)/.exec(url)?.[1];
}

/** A pull request's own hover card, the one its link shows everywhere in the app. */
export function PullRequestHover({ url, children }: { url: string; children: ReactNode }) {
  const link = describeLink(url);
  if (!link) return children;
  return (
    <Tooltip variant="card" placement="bottom" label={<LinkPreviewCard href={url} link={link} />}>
      {children}
    </Tooltip>
  );
}

/**
 * Opens a worker's pull request on GitHub. With what its chat or watch last
 * read of it, the checks dot tells how its checks went, and a pull request
 * that is no longer open says so.
 */
export function PullRequestChip({
  url,
  read,
}: {
  url: string;
  read?: { state: string | undefined; isDraft: boolean; checks?: PrChecksRollup | null };
}) {
  const number = pullRequestNumber(url);
  const kind = read?.state ? prKind({ ...read, state: read.state }) : undefined;
  const shown = number ? `#${number}` : 'PR';
  return (
    <PullRequestHover url={url}>
      <Chip
        icon={
          kind ? <PrStateIcon kind={kind} size={14} checks={read?.checks} plain /> : GitPullRequest
        }
        aria-label={number ? `Open pull request #${number}` : 'Open pull request'}
        onClick={() => {
          void openExternal(url);
        }}
        className="shrink-0 tabular-nums"
      >
        {kind && kind !== 'open' ? `${shown} · ${prKindLabel(kind)}` : shown}
      </Chip>
    </PullRequestHover>
  );
}

/** A worker's pull request as DROIDEX last read it. */
export function useWorkerPullRequest(worker: ProjectWorkerView | undefined) {
  const id = worker?.appSessionId;
  const metadata = useStoreSelector((state) =>
    id && id in state.chatMetadata ? state.chatMetadata[id] : undefined,
  );
  const watches = useStoreSelector((state) => state.prWatches);
  return worker && workerPullRequest(worker, metadata, watches);
}

// The one it reported, or else its chat's.
function workerPullRequest(
  { pullRequestUrl, appSessionId }: ProjectWorkerView,
  metadata: ChatMetadata | undefined,
  watches: PrWatches,
) {
  const url = pullRequestUrl ?? (appSessionId && chatPrUrls(metadata, watches, appSessionId)[0]);
  return url ? shownPullRequest(url, metadata, watches) : undefined;
}

/** A task's pull requests, and the one its row shows while it is under way: the latest still open, else the latest of any. */
export function useTaskPullRequest(reporters: readonly ProjectWorkerView[]) {
  const metadata: Partial<ChatMetadataMap> = useStoreSelector((state) => state.chatMetadata);
  const watches = useStoreSelector((state) => state.prWatches);
  const byUrl = new Map<string, ShownPullRequest>();
  for (const worker of reporters) {
    const read = workerPullRequest(worker, metadata[worker.appSessionId ?? ''], watches);
    if (!read) continue;
    // Of workers that report the same one, the last that knows its state speaks for it.
    const key = canonicalPrUrl(read.url);
    if (read.state !== undefined || !byUrl.has(key)) byUrl.set(key, read);
  }
  const pullRequests = [...byUrl.values()];
  // One whose state has not been read yet counts as open.
  const open = pullRequests.findLast(({ state = 'OPEN' }) => state.toUpperCase() === 'OPEN');
  return {
    pullRequests,
    pullRequest: open ?? pullRequests.at(-1),
    pullRequestOpen: open !== undefined,
  };
}

/** How many files a worker's checkout changed, when it last reported; opens the worker. */
export function FilesChip({ count, onOpen }: { count: number; onOpen: () => void }) {
  const files = `${String(count)} ${count === 1 ? 'file' : 'files'}`;
  return (
    <Chip
      icon={FileDiff}
      aria-label={`${files} changed`}
      onClick={onOpen}
      className="shrink-0 tabular-nums"
    >
      {files}
    </Chip>
  );
}

/** The model's catalog name, or its id when the catalog no longer lists it. */
export function useModelName(provider: ProviderKind, modelId: string | undefined) {
  const { models, statuses } = useStoreSelector(
    (state) => ({ models: state.models, statuses: state.providerStatuses }),
    shallowEqual,
  );
  if (!modelId) return undefined;
  return (
    catalogModel(providerModelCatalog(provider, models, statuses), modelId)?.displayName ?? modelId
  );
}

/**
 * The harness and the model as the composer's chip names it, such as
 * "Codex · GPT-6.2 Sol"; the full name shows on hover.
 */
function WorkerHarness({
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
      <span className="truncate text-caption text-muted">
        {model ? `${harness} · ${shortModelName(model)}` : harness}
      </span>
    </Tooltip>
  );
}

/** A worker's status and where it runs, as one line: "Working · Claude Code · Opus 5.5". */
export function StatusWithHarness({
  status,
  provider,
  modelId,
}: {
  status: StatusWords;
  provider: ProviderKind;
  modelId: string | undefined;
}) {
  return (
    <span className="flex min-w-0 items-center gap-1 text-caption text-muted">
      <StatusLine status={status} />
      <span aria-hidden="true">·</span>
      <WorkerHarness provider={provider} modelId={modelId} />
    </span>
  );
}
