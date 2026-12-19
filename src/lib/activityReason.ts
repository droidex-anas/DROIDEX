import {
  REPORT_WAKE_LIMIT,
  type PermissionRequest,
  type SessionQuestion,
  type SessionSummary,
} from '@droidex/protocol';
import type { ActivityDigest } from './activityDigest';
import type { ActivityStatus } from './sidebarActivity';
import type { PendingSecret } from '../hooks/storeSessionInteractions';
import { secretAsk } from './secrets';

export interface ActivityContext {
  session: SessionSummary;
  permission?: PermissionRequest;
  question?: SessionQuestion;
  secret?: PendingSecret;
  digest?: ActivityDigest;
}

// Why a chat is where it is in the inbox, for the caption under its title:
// the command waiting for approval, the question the model asked, the file it
// is editing, or the last thing it said.
export function activityReason(status: ActivityStatus, ctx: ActivityContext): string {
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
    case 'working':
      return ctx.digest?.activity ?? 'Thinking…';
    case 'review':
      return ctx.digest?.snippet ?? '';
    default:
      return '';
  }
}

function join(head: string, tail?: string): string {
  const rest = tail?.replace(/\s+/g, ' ').trim();
  return rest ? `${head} · ${rest}` : head;
}
