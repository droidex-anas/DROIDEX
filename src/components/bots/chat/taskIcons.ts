import {
  Archive,
  Automation,
  Clock,
  Eye,
  GitBranch,
  GitPullRequest,
  type IconComponent,
  Notebook,
  ShieldCheck,
} from '@droidex/icons';
import type { BotTaskKind } from '@droidex/protocol';

export const TASK_ICONS: Record<BotTaskKind, IconComponent> = {
  branch: GitBranch,
  pullRequest: GitPullRequest,
  review: Eye,
  security: ShieldCheck,
  automation: Automation,
  watch: Clock,
  tidy: Archive,
  brief: Notebook,
};
