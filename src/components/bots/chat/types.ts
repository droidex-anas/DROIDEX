// What the bot's chat shows. Renderer-only for now: the team's BotService
// fills these same shapes once it lands.

import type { BotBrowser, BotChild, BotPullRequest, DelegationJob } from '../kit/contract';
import type { PlanState } from '../kit/DelegationCard';
import type { TaskSuggestion } from '../kit/SuggestionsCard';
import type { BotStatus } from '../kit/status';
import type { AgentTurn, StatusLine } from '../kit/WorkCards';
import type { ProviderKind } from '@droidex/protocol';
import type { SamplePageState } from './SamplePage';

export type BotApp = 'github' | 'linear' | 'sentry' | 'figma' | 'vercel';

/** The reactions you can leave on a message, as in Messages. */
export const TAPBACKS = ['❤️', '👍', '👎', '😂', '‼️', '❓'] as const;
export type Tapback = (typeof TAPBACKS)[number];

/**
 * Something the bot texts you, or you text it. Nothing else ever appears in the
 * chat. Either side can leave one reaction on it, and your texts can reply to one.
 */
export type ChatItem = {
  id: string;
  at: number;
  tapbacks?: { from: 'bot' | 'you'; tapback: Tapback }[];
  replyTo?: string;
} & (
  | { kind: 'text'; from: 'bot' | 'you'; text: string }
  | { kind: 'choice'; prompt: string; options: string[]; picked: string | null }
  | { kind: 'checklist'; title: string; lines: StatusLine[] }
  | { kind: 'file'; name: string; meta: string }
  | { kind: 'suggestions'; suggestions: TaskSuggestion[] }
  | { kind: 'plan'; jobs: DelegationJob[]; state: PlanState }
  | { kind: 'team'; agents: BotChild[] }
  | { kind: 'talk'; provider: ProviderKind; task: string; turns: AgentTurn[] }
  | {
      kind: 'pull-request';
      pr: BotPullRequest;
      fixes: { text: string; by: string }[];
      merging: boolean;
    }
  | { kind: 'memory'; text: string; saved: boolean }
  | { kind: 'browser'; browser: BotBrowser; page: SamplePageState }
  | { kind: 'before-after'; title: string; before: SamplePageState; after: SamplePageState }
);

export type ItemOf<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>;

type WithoutStamp<T> = T extends unknown ? Omit<T, 'id' | 'at'> : never;
export type NewItem = WithoutStamp<ChatItem>;

export interface ActivityEntry {
  id: string;
  title: string;
  detail: string;
  state: Extract<BotStatus, 'done' | 'needs-you' | 'running'>;
  app?: BotApp;
  at: number;
  /** The message it started from, so the panel can scroll the chat to it. */
  itemId?: string;
}

export interface BotFile {
  id: string;
  name: string;
  meta: string;
  at: number;
  /** The message that brought it, so the panel can scroll the chat to it. */
  itemId?: string;
}

/** As the bot's contract allows. */
export const INSTRUCTIONS_LIMIT = 4000;

export const CHECK_INS = [
  { value: 'needs', label: 'When it needs me', phrase: 'when I need you' },
  { value: 'morning', label: 'Every morning', phrase: 'every morning' },
  { value: 'done', label: 'When work is done', phrase: 'when work is done' },
] as const;

export type CheckIn = (typeof CHECK_INS)[number]['value'];

export const APP_NAMES: Record<BotApp, string> = {
  github: 'GitHub',
  linear: 'Linear',
  sentry: 'Sentry',
  figma: 'Figma',
  vercel: 'Vercel',
};
