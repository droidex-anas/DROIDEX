import { createContext, type ComponentType, type ReactNode } from 'react';

/** `bot` is whom the chat is with. What the user's Bot or `chat`, another of their chats, sent comes as text. */
export type MessageBubbleView = ComponentType<
  | { from: 'bot' | 'you'; children: ReactNode }
  | { from: 'users-bot'; children: string }
  | { from: 'chat'; chat: string; name: string; children: string }
>;

/** Set where a chat reads as messages: the bubble the words of both sides stand in. */
export const MessageBubble = createContext<MessageBubbleView | null>(null);
