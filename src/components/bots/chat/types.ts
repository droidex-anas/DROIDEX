// What the bot's chat shows. Renderer-only for now: the team's BotService
// fills these same shapes once it lands.

export type BotApp = 'github' | 'linear' | 'sentry' | 'figma' | 'vercel';

export interface ChecklistLine {
  label: string;
  detail: string;
  state: 'done' | 'waiting' | 'running';
}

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
  | { kind: 'choice'; prompt: string; note?: string; options: string[]; picked: string | null }
  | { kind: 'checklist'; intro?: string; lines: ChecklistLine[] }
  | { kind: 'file'; name: string; meta: string }
  | { kind: 'connection'; app: BotApp }
);

type WithoutStamp<T> = T extends unknown ? Omit<T, 'id' | 'at'> : never;
export type NewItem = WithoutStamp<ChatItem>;

export interface ActivityEntry {
  id: string;
  title: string;
  detail: string;
  state: 'done' | 'needs_you' | 'working';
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

export const CHECK_INS = [
  { id: 'needs', label: 'When it needs me' },
  { id: 'morning', label: 'Every morning' },
  { id: 'done', label: 'When work is done' },
] as const;

export type CheckIn = (typeof CHECK_INS)[number]['id'];

export const APP_NAMES: Record<BotApp, string> = {
  github: 'GitHub',
  linear: 'Linear',
  sentry: 'Sentry',
  figma: 'Figma',
  vercel: 'Vercel',
};
