import {
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  GitPullRequestMerged,
  type IconComponent,
} from '@droidex/icons';

import type { PrKind, PrTone } from '../../../lib/github';

// How a pull request's state reads wherever it is named: the PR header and a
// pull request link's hover card.
export const PR_STATE_BADGE: Record<PrKind, { tone: PrTone; icon: IconComponent }> = {
  open: { tone: 'success', icon: GitPullRequest },
  draft: { tone: 'neutral', icon: GitPullRequestDraft },
  merged: { tone: 'accent', icon: GitPullRequestMerged },
  closed: { tone: 'danger', icon: GitPullRequestClosed },
};
