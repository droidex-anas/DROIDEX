import { createIcon } from './Icon.js';

export const GitCommit = createIcon(
  'git-commit',
  <>
    <circle cx="12" cy="12" r="4.5" />
    <path d="M2.5 12h5m9 0h5" />
  </>,
);

// Branch and pull request family: a shared source rail on the left, state on the right.
// Status glyphs tint their state node; navigation and action glyphs stay outline.
const SOURCE_RAIL = (
  <>
    <circle cx="6.5" cy="5.5" r="2.5" />
    <circle cx="6.5" cy="18.5" r="2.5" />
    <path d="M6.5 8v8" />
  </>
);
export const GitBranch = createIcon(
  'git-branch',
  <>
    {SOURCE_RAIL}
    <circle cx="17.5" cy="5.5" r="2.5" />
    <path d="M6.5 15q0-3 3.5-3h3q4.5 0 4.5-4" />
  </>,
);
const TINT = { fill: 'currentColor', fillOpacity: 0.3 };
const BODY_TINT = { fill: 'currentColor', fillOpacity: 0.12 };

export const GitPullRequest = createIcon(
  'git-pull-request',
  <>
    {SOURCE_RAIL}
    <circle cx="17.5" cy="18.5" r="2.5" />
    <path d="M17.5 16v-6a4.5 4.5 0 0 0-4.5-4.5h-1" />
    <path d="m14.25 3-2.5 2.5 2.5 2.5" />
  </>,
);

export const GitPullRequestDraft = createIcon(
  'git-pull-request-draft',
  <>
    {SOURCE_RAIL}
    <circle cx="17.5" cy="18.5" r="2.5" {...TINT} />
    <circle cx="17.5" cy="12" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="17.5" cy="6.5" r="0.9" fill="currentColor" stroke="none" />
  </>,
);

export const GitPullRequestMerged = createIcon(
  'git-pull-request-merged',
  <>
    {SOURCE_RAIL}
    <circle cx="17.5" cy="15" r="2.5" {...TINT} />
    <path d="M6.5 8a7 7 0 0 0 7 7h1.5" />
  </>,
);

export const GitPullRequestClosed = createIcon(
  'git-pull-request-closed',
  <>
    {SOURCE_RAIL}
    <circle cx="17.5" cy="18.5" r="2.5" {...TINT} />
    <path d="M17.5 16v-4.5" />
    <path d="m15.5 4.5 4 4m0-4-4 4" />
  </>,
);

export const GitPullRequestCreate = createIcon(
  'git-pull-request-create',
  <>
    {SOURCE_RAIL}
    <path d="M17.5 14.5V10a4.5 4.5 0 0 0-4.5-4.5h-1" />
    <path d="m14.25 3-2.5 2.5 2.5 2.5" />
    <path d="M17.5 17v4.5m-2.25-2.25h4.5" />
  </>,
);

export const GitFork = createIcon(
  'git-fork',
  <>
    <circle cx="6.5" cy="5.5" r="2.5" />
    <circle cx="17.5" cy="5.5" r="2.5" />
    <circle cx="12" cy="18.5" r="2.5" />
    <path d="M6.5 8v1a3.5 3.5 0 0 0 3.5 3.5h4A3.5 3.5 0 0 0 17.5 9V8" />
    <path d="M12 12.5V16" />
  </>,
);

export const Issue = createIcon(
  'issue',
  <>
    <circle cx="12" cy="12" r="8.5" {...BODY_TINT} />
    <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
  </>,
);

export const IssueClosed = createIcon(
  'issue-closed',
  <>
    <circle cx="12" cy="12" r="8.5" {...BODY_TINT} />
    <path d="M7.75 12.1 10.65 15 16.25 9" />
  </>,
);

export const CodeReview = createIcon(
  'code-review',
  <>
    <path d="M8 17.5h-.5a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4h9a4 4 0 0 1 4 4v5.5a4 4 0 0 1-4 4h-4L8 21Z" />
    <path d="m10 8.5-2.25 2.25L10 13m4-4.5 2.25 2.25L14 13" />
  </>,
);

export const Repository = createIcon(
  'repository',
  <>
    <path d="M5 17.5V7q0-3.5 3.5-3.5H17q2 0 2 2v10H7.5a2.5 2.5 0 0 0 0 5H19M16.5 15.5v5" />
    <path d="M9 3.5v7l2.5-1.75L14 10.5v-7" />
  </>,
);

export const GitCompareArrows = createIcon(
  'git-compare-arrows',
  <>
    <circle cx="6" cy="18" r="2.4" />
    <circle cx="18" cy="6" r="2.4" />
    <path d="M6 15.6V9a3.5 3.5 0 0 1 3.5-3.5H14" />
    <path d="m11.5 3 2.5 2.5-2.5 2.5" />
    <path d="M18 8.4V15a3.5 3.5 0 0 1-3.5 3.5H10" />
    <path d="m12.5 21-2.5-2.5 2.5-2.5" />
  </>,
);

// The Review tool: a tile of changes waiting to be read.
export const Changes = createIcon(
  'changes',
  <>
    <rect x="4" y="3.5" width="16" height="17" rx="4.5" />
    <path d="M9 9h6m-3-3v6m-3 4h6" />
  </>,
);

// A worktree forks the checkout in two: a trunk that splits into two arrows.
export const Worktree = createIcon(
  'worktree',
  <path d="M3 12h6q2 0 3.5-1.5L20 3m-5 0h5v5m-6 7 6 6m-5 0h5v-5" />,
);
