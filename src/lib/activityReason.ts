import {
  REPORT_WAKE_LIMIT,
  type PermissionRequest,
  type SessionQuestion,
  type SessionSummary,
  type SessionActivityStatus,
} from '@droidex/protocol';
import type { GitDiffStat } from '../types/vcs';
import type { ActivityDigest } from './activityDigest';
import type { PendingSecret } from '../hooks/storeSessionInteractions';
import { secretAsk } from './secrets';

export interface ActivityContext {
  session: SessionSummary;
  permission?: PermissionRequest;
  question?: SessionQuestion;
  secret?: PendingSecret;
  digest?: ActivityDigest;
  diff?: GitDiffStat;
}

// One line under the title saying why a chat is where it is in the inbox:
// the command waiting for approval, the question the model asked, the file it
// is editing, or the changes sitting uncommitted.
export function activityReason(status: SessionActivityStatus, ctx: ActivityContext): string {
  switch (status) {
    case 'approval':
      if (ctx.permission) return join('Approve', ctx.permission.detail || ctx.permission.title);
      return ctx.secret ? secretAsk(ctx.secret) : '';
    case 'input':
      return ctx.question?.questions[0]?.question ?? (ctx.secret ? secretAsk(ctx.secret) : '');
    case 'plan':
      return ctx.session.phase === 'awaiting_plan_approval'
        ? 'Plan is ready for your approval'
        : 'Ready to start';
    case 'reports':
      return `${String(REPORT_WAKE_LIMIT)} reports since your last message`;
    case 'failed':
      if (ctx.session.usageLimit) return 'Usage limit reached';
      return join('Failed', ctx.session.interruptReason ?? ctx.digest?.snippet);
    case 'interrupted':
      return ctx.session.interruptReason ?? 'Turn was interrupted';
    case 'working':
      return ctx.digest?.activity ?? 'Thinking…';
    case 'ship':
      return ctx.diff ? diffSummary(ctx.diff) : '';
    case 'reply':
    case 'review':
    case 'ready':
      return ctx.digest?.snippet ?? '';
    default:
      return '';
  }
}

function join(head: string, tail?: string): string {
  const rest = tail?.replace(/\s+/g, ' ').trim();
  return rest ? `${head} · ${rest}` : head;
}

function diffSummary(diff: GitDiffStat): string {
  const files = `${String(diff.files)} file${diff.files === 1 ? '' : 's'} uncommitted`;
  return `${files} · +${String(diff.additions)} −${String(diff.deletions)}`;
}
