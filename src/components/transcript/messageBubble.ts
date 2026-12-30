import { createContext, type ComponentType, type ReactNode } from 'react';

export type MessageBubbleView = ComponentType<{ from: 'bot' | 'you'; children: ReactNode }>;

/** Set where a chat reads as messages: the bubble the words of both sides stand in. */
export const MessageBubble = createContext<MessageBubbleView | null>(null);
