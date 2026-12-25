import { useMemo, useState, type ReactNode } from 'react';
import { GitCommit, GitPullRequest, GitPullRequestDraft, type IconComponent } from '@droidex/icons';

import type { PrComment, PrCommit, PullRequest } from '../../../types/vcs';
import { displayLogin } from '../lib/prIdentity';
import { prAbsoluteTime, prRelativeTime } from '../lib/prTime';
import { buildPrTimeline, openedEvent, shortSha } from '../lib/prTimeline';
import { GithubAvatar } from './GithubAvatar';
import { FoldChevron, Collapse } from '../../../components/ui/Collapse';
import { rowFill } from '../../../components/ui/Row';
import { PrCommentCard } from './PrCommentCard';

function TimelineRow({ marker, children }: { marker: ReactNode; children: ReactNode }) {
  return (
    <div className="relative flex items-start gap-3 pb-3 last:pb-0">
      <div className="relative z-10 flex w-control-md shrink-0 justify-center bg-bg">{marker}</div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

function IconMarker({ icon }: { icon: IconComponent }) {
  const Icon = icon;
  return (
    <span className="flex size-control-md items-center justify-center rounded-full bg-elevated text-secondary">
      <Icon className="size-icon-md" aria-hidden="true" />
    </span>
  );
}

function EventRow({ pr }: { pr: PullRequest }) {
  const event = openedEvent(pr);
  if (!event) return null;
  const time = prRelativeTime(event.createdAt);
  return (
    <TimelineRow
      marker={<IconMarker icon={event.isDraft ? GitPullRequestDraft : GitPullRequest} />}
    >
      <p className="pt-1.5 text-body text-secondary">
        <span className="font-medium text-primary">{displayLogin(event.author)}</span> opened this
        pull request
        {time ? (
          <span title={prAbsoluteTime(event.createdAt)} className="tabular-nums text-muted">
            {' · '}
            {time} ago
          </span>
        ) : null}
      </p>
    </TimelineRow>
  );
}

function CommitRow({ commit }: { commit: PrCommit }) {
  const time = prRelativeTime(commit.committedDate);
  return (
    <div className="flex min-w-0 items-center gap-2 py-1">
      <GithubAvatar login={commit.author} size={16} />
      <span className="min-w-0 flex-1 truncate text-body text-primary">
        {commit.headline || shortSha(commit.oid)}
      </span>
      <span className="shrink-0 text-caption tabular-nums text-muted">{shortSha(commit.oid)}</span>
      {time ? (
        <span
          title={prAbsoluteTime(commit.committedDate)}
          className="shrink-0 text-caption tabular-nums text-muted"
        >
          {time} ago
        </span>
      ) : null}
    </div>
  );
}

// A run of commits folds behind its own header, so a 40-commit branch never
// pushes the conversation off screen; a single commit is shown outright.
function CommitsEntry({ commits }: { commits: PrCommit[] }) {
  const [open, setOpen] = useState(commits.length === 1);
  const latest = commits.at(-1);
  const time = prRelativeTime(latest?.committedDate ?? null);
  return (
    <TimelineRow marker={<IconMarker icon={GitCommit} />}>
      <div className="pt-1">
        <div className="-mx-2">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => {
              setOpen((value) => !value);
            }}
            className={`group flex h-control-md w-full items-center gap-2 px-2 text-left ${rowFill(false)}`}
          >
            <span className="text-body tabular-nums text-secondary">
              {commits.length} {commits.length === 1 ? 'commit' : 'commits'}
            </span>
            <FoldChevron open={open} />
            {time ? (
              <span className="ml-auto shrink-0 text-caption tabular-nums text-muted">
                {time} ago
              </span>
            ) : null}
          </button>
        </div>
        <Collapse open={open}>
          <div className="pt-1">
            {commits.map((commit) => (
              <CommitRow key={commit.oid} commit={commit} />
            ))}
          </div>
        </Collapse>
      </div>
    </TimelineRow>
  );
}

export function PrTimeline({
  pr,
  comments,
  commits,
  loading,
  error,
}: {
  pr: PullRequest | null;
  comments: PrComment[];
  commits: PrCommit[];
  loading: boolean;
  error: string | null;
}) {
  const items = useMemo(() => buildPrTimeline(comments, commits), [comments, commits]);
  const showEmpty = items.length === 0 && !loading;
  return (
    <div>
      {error ? <p className="mb-3 text-body text-muted">{error}</p> : null}
      {/* The rail sits behind the markers, which paint their own background so
          the line reads as a connector between events. */}
      <div className="relative">
        <span
          aria-hidden="true"
          className="absolute top-2 bottom-2 w-px -translate-x-1/2 bg-divider"
          style={{ left: 'calc(var(--size-control-md) / 2)' }}
        />
        {pr ? <EventRow pr={pr} /> : null}
        {items.map((item) =>
          item.kind === 'comment' ? (
            <TimelineRow
              key={item.id}
              marker={<GithubAvatar login={item.comment.author} size={32} />}
            >
              <PrCommentCard comment={item.comment} />
            </TimelineRow>
          ) : (
            <CommitsEntry key={item.id} commits={item.commits} />
          ),
        )}
      </div>
      {loading && items.length === 0 ? (
        <div className="mt-2 h-20 rounded-lg bg-elevated/30" />
      ) : null}
      {showEmpty && !error ? (
        <p className="mt-1 pl-11 text-body text-muted">
          No comments yet. Start the conversation below.
        </p>
      ) : null}
    </div>
  );
}
