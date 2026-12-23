// What the bot's chat shows. Renderer-only for now: the team's BotService
// fills these same shapes once it lands.

import type { BotAgent } from '../kit/botAgents';
import type { BotBrowser, BotChild, BotPullRequest } from '../kit/contract';
import type { BotStatus } from '../kit/status';
import type { AgentTurn, StatusLine } from '../kit/WorkCards';
import type { SamplePageState } from './SamplePage';

export type BotApp = 'github' | 'linear' | 'sentry' | 'figma' | 'vercel';

/** What the bot asks when you first meet, one at a time. */
export type Question = 'name' | 'focus' | 'updates';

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
  | {
      kind: 'choice';
      prompt: string;
      options: string[];
      /** Your answer: an option, or what you texted instead. */
      picked: string | null;
      /** What the introduction is asking, when it is the one asking. */
      asks?: Question;
    }
  | { kind: 'checklist'; title: string; lines: StatusLine[] }
  | { kind: 'file'; name: string; meta: string }
  | { kind: 'team'; agents: BotChild[] }
  | { kind: 'talk'; provider: BotAgent; task: string; turns: AgentTurn[] }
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

export const APP_NAMES: Record<BotApp, string> = {
  github: 'GitHub',
  linear: 'Linear',
  sentry: 'Sentry',
  figma: 'Figma',
  vercel: 'Vercel',
};
